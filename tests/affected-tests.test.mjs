#!/usr/bin/env node
// scripts/affected-tests.mjs against fixture repos made in the temp dir (git init, commit, change files).
// No Claude calls, no network.   node tests/affected-tests.test.mjs   (or node --test tests/affected-tests.test.mjs)

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { affected } from "../scripts/affected-tests.mjs";

const script = resolve(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "affected-tests.mjs");
const tmp = mkdtempSync(join(tmpdir(), "alon-skills-affected-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

let n = 0;
// A git repo holding `files` in one commit; returns its dir and the commit's sha.
function repo(files) {
  const dir = join(tmp, `r${n++}`);
  mkdirSync(dir);
  write(dir, files);
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--no-verify", "-m", "base");
  return { dir, base: git(dir, "rev-parse", "HEAD").trim() };
}
function write(dir, files) {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
}
function commit(dir, files) {
  write(dir, files);
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--no-verify", "-m", "change");
}
function git(dir, ...args) {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}
function run(dir, ...args) {
  const r = spawnSync(process.execPath, [script, "--repo", dir, ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr, json: args.includes("--json") && r.stdout ? JSON.parse(r.stdout) : null };
}
const lines = (s) => s.split(/\r?\n/).filter(Boolean);

const gradle = {
  "settings.gradle": "include 'app', 'lib'\n",
  gradlew: "#!/bin/sh\n",
  "app/build.gradle": "plugins { id 'java' }\n",
  "lib/build.gradle": "plugins { id 'java' }\n",
  "app/src/main/java/com/acme/Foo.java": "package com.acme; class Foo {}\n",
  "app/src/test/java/com/acme/FooTest.java": "package com.acme; class FooTest {}\n",
  "app/src/test/java/com/acme/web/FooIT.java": "package com.acme.web; class FooIT {}\n",
  "app/src/test/java/com/acme/BarTest.java": "package com.acme; class BarTest {}\n",
  "app/src/main/java/com/acme/Lonely.java": "package com.acme; class Lonely {}\n",
  "lib/src/main/kotlin/com/acme/lib/Util.kt": "package com.acme.lib\nobject Util\n",
  "lib/src/test/kotlin/com/acme/lib/UtilTests.kt": "package com.acme.lib\nclass UtilTests\n",
};

test("Gradle multi-module: a main class maps to its Test/IT classes, per module, from --base", () => {
  const r = repo(gradle);
  commit(r.dir, { "app/src/main/java/com/acme/Foo.java": "package com.acme; class Foo { int x; }\n" });
  write(r.dir, { "lib/src/main/kotlin/com/acme/lib/Util.kt": "package com.acme.lib\nobject Util { val x = 1 }\n" }); // uncommitted
  const o = run(r.dir, "--base", r.base);
  assert.equal(o.code, 0, o.err);
  assert.deepEqual(lines(o.out), [
    "./gradlew :app:test --tests com.acme.FooTest --tests com.acme.web.FooIT",
    "./gradlew :lib:test --tests com.acme.lib.UtilTests",
  ]);
});

test("Gradle: a changed test maps to itself; single-module build; gradlew.bat only on Windows", () => {
  const r = repo(gradle);
  assert.deepEqual(affected(r.dir, ["app/src/test/java/com/acme/BarTest.java"]).commands, ["./gradlew :app:test --tests com.acme.BarTest"]);
  const single = repo({
    "build.gradle": "",
    "gradlew.bat": "",
    "src/main/java/a/Foo.java": "",
    "src/test/java/a/FooIntegrationTest.java": "",
  });
  assert.deepEqual(affected(single.dir, ["src/main/java/a/Foo.java"], { platform: "win32" }).commands, ["gradlew.bat test --tests a.FooIntegrationTest"]);
  assert.deepEqual(affected(single.dir, ["src/main/java/a/Foo.java"], { platform: "linux" }).commands, ["./gradlew test --tests a.FooIntegrationTest"]);
});

test("Gradle: a main class with no test falls back to its package's tests; a build file never widens the scope", () => {
  const r = repo(gradle);
  // Lonely has no LonelyTest: the test classes of its own package run (not the sub-package's FooIT, not the suite).
  let o = run(r.dir, "--files", "app/src/main/java/com/acme/Lonely.java");
  assert.equal(o.code, 0, o.err);
  assert.deepEqual(lines(o.out), ["./gradlew :app:test --tests com.acme.BarTest --tests com.acme.FooTest"]);
  assert.match(o.err, /^affected-tests: fallback: no test found for app\/src\/main\/java\/com\/acme\/Lonely\.java/);
  // A build file beside a mapped class: the class's tests run, the build file is left to CI.
  o = run(r.dir, "--files", "app/src/main/java/com/acme/Foo.java,app/build.gradle", "--json");
  assert.equal(o.code, 0);
  assert.equal(o.json.scope, "fallback");
  assert.deepEqual(o.json.commands, ["./gradlew :app:test --tests com.acme.FooTest --tests com.acme.web.FooIT"]);
  assert.match(o.json.reason, /build, config or CI file changed for app\/build\.gradle.*left to CI: app\/build\.gradle/);
  // A config file alone has no test nearby: exit 3, scope "ci", nothing to run locally.
  o = run(r.dir, "--files", "app/src/main/resources/application-prod.yml", "--json");
  assert.equal(o.code, 3);
  assert.equal(o.json.scope, "ci");
  assert.deepEqual(o.json.commands, []);
  assert.match(o.json.reason, /application-prod\.yml.*leave it to CI/);
});

test("fallback: a changed service whose tests are named after the feature runs its package's tests, never the suite", () => {
  // The shape of ClinTrack NTF-01 (2026-12-15), where exit 3 sent three stages to the full 912-test suite: an existing
  // service changes, its tests are EvaluationApiTests and friends, and the same diff adds WaitingController + WaitingTests.
  const r = repo({
    "backend/pom.xml": "<project/>",
    "backend/mvnw": "#!/bin/sh\n",
    "backend/src/main/java/com/clintrack/account/ApprovalService.java": "",
    "backend/src/main/java/com/clintrack/evaluation/EvaluationService.java": "",
    "backend/src/main/java/com/clintrack/review/ReviewService.java": "",
    "backend/src/test/java/com/clintrack/ClintrackApplicationTests.java": "",
    "backend/src/test/java/com/clintrack/account/ApprovalTests.java": "",
    "backend/src/test/java/com/clintrack/evaluation/EvaluationApiTests.java": "",
    "backend/src/test/java/com/clintrack/evaluation/EvaluationClockTests.java": "",
    "backend/src/test/java/com/clintrack/evaluation/FormativeTemplates.java": "", // a helper, not a test class
    "backend/src/test/java/com/clintrack/evaluation/sub/DeepTests.java": "",
    "backend/src/test/java/com/clintrack/filing/FilingApiTests.java": "",
  });
  commit(r.dir, {
    "backend/src/main/java/com/clintrack/account/ApprovalService.java": "class ApprovalService {}\n",
    "backend/src/main/java/com/clintrack/account/WaitingController.java": "class WaitingController {}\n",
    "backend/src/main/java/com/clintrack/evaluation/EvaluationService.java": "class EvaluationService {}\n",
    "backend/src/main/java/com/clintrack/review/ReviewService.java": "class ReviewService {}\n",
    "backend/src/test/java/com/clintrack/account/WaitingTests.java": "class WaitingTests {}\n",
    "TODO_WORKFLOW.md": "x",
    ".build-loop/NTF-01.json": "{}",
  });
  const o = run(r.dir, "--base", r.base, "--json");
  assert.equal(o.code, 0, o.err);
  assert.equal(o.json.scope, "fallback");
  assert.deepEqual(o.json.commands, ["cd backend && ./mvnw -q test -Dtest=WaitingTests,EvaluationApiTests,EvaluationClockTests"]);
  assert.deepEqual(o.json.tests, [
    "backend/src/test/java/com/clintrack/account/WaitingTests.java",
    "backend/src/test/java/com/clintrack/evaluation/EvaluationApiTests.java",
    "backend/src/test/java/com/clintrack/evaluation/EvaluationClockTests.java",
  ]);
  assert.match(o.json.reason, /no test found for backend\/src\/main\/java\/com\/clintrack\/evaluation\/EvaluationService\.java/);
  // review/ has no test package: ReviewService is named as left to CI, and it does not pull in the whole suite.
  assert.match(o.json.reason, /left to CI: backend\/src\/main\/java\/com\/clintrack\/review\/ReviewService\.java$/);
  // Text mode: the command on stdout, the reason on stderr.
  const t = run(r.dir, "--base", r.base);
  assert.equal(t.code, 0);
  assert.deepEqual(lines(t.out), o.json.commands);
  assert.match(t.err, /^affected-tests: fallback: /);
});

test("fallback for JS and Python: the tests beside the source or in a mirrored test dir; a flat test dir is exit 3", () => {
  const js = repo({
    "package.json": JSON.stringify({ devDependencies: { vitest: "^3" } }),
    "src/billing/index.ts": "",
    "src/billing/invoice.test.ts": "",
    "src/billing/__tests__/totals.ts": "",
    "tests/billing/refund.test.ts": "",
    "tests/auth/index.test.ts": "",
    "tests/smoke.test.ts": "",
  });
  let r = affected(js.dir, ["src/billing/index.ts"]);
  assert.equal(r.scope, "fallback");
  assert.deepEqual(r.commands, ["npx vitest run src/billing/__tests__/totals.ts src/billing/invoice.test.ts tests/billing/refund.test.ts"]);
  const py = repo({ "app/billing/utils.py": "", "app/billing/test_invoice.py": "", "tests/billing/test_refund.py": "", "tests/auth/test_utils.py": "", "tests/test_smoke.py": "" });
  r = affected(py.dir, ["app/billing/utils.py"]);
  assert.equal(r.scope, "fallback");
  assert.deepEqual(r.commands, ["python -m pytest app/billing/test_invoice.py tests/billing/test_refund.py"]);
  // A deleted source still finds its neighbours by path.
  assert.deepEqual(affected(py.dir, ["app/billing/gone.py"]).commands, r.commands);
  // Only a flat tests/ dir: that is the whole suite, so nothing runs locally.
  const flat = repo({ "scripts/tracker.mjs": "", "tests/ledger.test.mjs": "", "tests/enforce.test.mjs": "" });
  const o = run(flat.dir, "--files", "scripts/tracker.mjs", "--json");
  assert.equal(o.code, 3);
  assert.equal(o.json.scope, "ci");
});

test("Maven: a new class and its new test, named differently, run that test by name", () => {
  // ClinTrack's layout: the build sits in backend/, the tests are named after the feature, not after the class.
  const r = repo({
    "backend/pom.xml": "<project/>",
    "backend/mvnw": "#!/bin/sh\n",
    "backend/src/main/java/com/acme/account/ApprovalService.java": "",
    "backend/src/main/java/com/acme/review/ReviewService.java": "",
    "backend/src/test/java/com/acme/account/ApprovalTests.java": "",
  });
  const pair = { "backend/src/main/java/com/acme/account/WaitingController.java": "class WaitingController {}\n", "backend/src/test/java/com/acme/account/WaitingTests.java": "class WaitingTests {}\n" };
  write(r.dir, pair); // untracked: --base sees the brand-new pair
  let o = run(r.dir, "--base", r.base);
  assert.equal(o.code, 0, o.err);
  assert.deepEqual(lines(o.out), ["cd backend && ./mvnw -q test -Dtest=WaitingTests"]);
  // A class changed in the same package rides on the same changed test.
  assert.deepEqual(affected(r.dir, [...Object.keys(pair), "backend/src/main/java/com/acme/account/ApprovalService.java"]).commands, ["cd backend && ./mvnw -q test -Dtest=WaitingTests"]);
  // The new class alone, a changed test in another package, or a changed test helper: no narrow scope, so the
  // fallback runs the package's test classes beside what the change set touches.
  const alone = affected(r.dir, ["backend/src/main/java/com/acme/account/WaitingController.java"]);
  assert.equal(alone.scope, "fallback");
  assert.deepEqual(alone.commands, ["cd backend && ./mvnw -q test -Dtest=ApprovalTests,WaitingTests"]);
  const far = affected(r.dir, [...Object.keys(pair), "backend/src/main/java/com/acme/review/ReviewService.java"]);
  assert.equal(far.scope, "fallback");
  assert.deepEqual(far.commands, ["cd backend && ./mvnw -q test -Dtest=WaitingTests"]);
  assert.match(far.reason, /left to CI: .*ReviewService\.java/);
  write(r.dir, { "backend/src/test/java/com/acme/account/Fixtures.java": "" });
  assert.equal(affected(r.dir, ["backend/src/main/java/com/acme/account/WaitingController.java", "backend/src/test/java/com/acme/account/Fixtures.java"]).scope, "fallback");
});

test("Maven: module mapping with -pl and -Dtest", () => {
  const r = repo({
    "pom.xml": "<project/>",
    "svc/pom.xml": "<project/>",
    "svc/src/main/java/a/b/Bar.java": "",
    "svc/src/test/java/a/b/BarTests.java": "",
    "svc/src/test/java/a/b/BarIT.java": "",
  });
  commit(r.dir, { "svc/src/main/java/a/b/Bar.java": "class Bar {}" });
  const o = run(r.dir, "--base", r.base);
  assert.equal(o.code, 0, o.err);
  assert.deepEqual(lines(o.out), ["mvn -q -pl svc test -Dtest=BarIT,BarTests"]);
});

test("Flyway: a data migration maps to migration tests by name, version or description; with none, exit 3", () => {
  const mig = "src/main/resources/db/migration/V7__insert_invoice_template.sql";
  const files = {
    "build.gradle": "",
    gradlew: "",
    [mig]: "INSERT INTO templates VALUES (1);\n",
    "src/test/java/a/InvoiceTemplateMigrationTest.java": "class InvoiceTemplateMigrationTest {}",
    "src/test/java/a/VersionCheck.java": "// asserts V7 is applied\nclass VersionCheck {}",
    "src/test/java/a/InvoiceTemplateRenderTest.java": "class InvoiceTemplateRenderTest {}",
    "src/test/java/a/SchemaCheck.java": "// runs Flyway against H2\nclass SchemaCheck {}",
    "src/test/java/a/TemplateEngineTest.java": "// renders a Template\nclass TemplateEngineTest {}",
    "src/test/java/a/V70Check.java": "// asserts V70\nclass V70Check {}",
    "src/test/java/a/UnrelatedTest.java": "class UnrelatedTest {}",
  };
  const r = repo(files);
  let o = run(r.dir, "--files", mig, "--json");
  assert.equal(o.code, 0, o.err);
  // A bare "Template" or a Flyway mention in the text selects nothing; V70 is not V7.
  assert.deepEqual(o.json.commands, ["./gradlew test --tests a.InvoiceTemplateMigrationTest --tests a.InvoiceTemplateRenderTest --tests a.VersionCheck"]);

  const bare = repo(Object.fromEntries(Object.entries(files).filter(([k]) => !/Migration|VersionCheck|Render/.test(k))));
  o = run(bare.dir, "--files", mig);
  assert.equal(o.code, 3);
  assert.match(o.err, /V7__insert_invoice_template\.sql/);
});

test("Flyway: a one-token description selects by class name only", () => {
  const mig = "src/main/resources/db/migration/V3_1__seed_wards.sql";
  const r = repo({
    "build.gradle": "",
    gradlew: "",
    [mig]: "INSERT INTO wards VALUES (1);\n",
    "src/test/java/a/WardsRepositoryTest.java": "class WardsRepositoryTest {}",
    "src/test/java/a/OtherTest.java": "// loads wards\nclass OtherTest {}",
    "src/test/java/a/LegacyCheck.java": "// checks V3_1\nclass LegacyCheck {}",
  });
  const o = run(r.dir, "--files", mig, "--json");
  assert.equal(o.code, 0, o.err);
  assert.deepEqual(o.json.commands, ["./gradlew test --tests a.LegacyCheck --tests a.WardsRepositoryTest"]);
});

test("vitest: foo.ts maps to foo.test.ts; monorepo runs from the nearest package.json; jest too", () => {
  const r = repo({
    "package.json": JSON.stringify({ private: true, workspaces: ["packages/*"] }),
    "packages/web/package.json": JSON.stringify({ devDependencies: { vitest: "^3" } }),
    "packages/web/src/foo.ts": "export const x = 1;\n",
    "packages/web/src/foo.test.ts": "",
    "packages/web/src/__tests__/foo.tsx": "",
    "packages/api/package.json": JSON.stringify({ scripts: { test: "jest" } }),
    "packages/api/lib/bar.js": "",
    "packages/api/lib/bar.spec.js": "",
  });
  commit(r.dir, { "packages/web/src/foo.ts": "export const x = 2;\n", "packages/api/lib/bar.js": "//\n" });
  const o = run(r.dir, "--base", r.base, "--json");
  assert.equal(o.code, 0, o.err);
  assert.deepEqual(o.json.commands.sort(), [
    "cd packages/api && npx jest lib/bar.spec.js",
    "cd packages/web && npx vitest run src/__tests__/foo.tsx src/foo.test.ts",
  ]);
  assert.deepEqual(o.json.tests.sort(), ["packages/api/lib/bar.spec.js", "packages/web/src/__tests__/foo.tsx", "packages/web/src/foo.test.ts"]);
});

test("Playwright: a spec under the config's testDir runs with the package's e2e script, never vitest", () => {
  const frontend = {
    "frontend/package.json": JSON.stringify({
      scripts: { test: "vitest run", "test:e2e": "playwright test" },
      devDependencies: { vitest: "^3", "@playwright/test": "^1" },
    }),
    "frontend/playwright.config.ts": 'export default defineConfig({ testDir: "./e2e", workers: 1 })\n',
    "frontend/vite.config.ts": "export default {}\n",
    "frontend/e2e/ntf-03-waiting.spec.ts": 'import { open } from "./p4-10-helpers"\n',
    "frontend/e2e/other.spec.ts": 'import x from "./unrelated"\n',
    "frontend/e2e/p4-10-helpers.ts": "export const open = 1\n",
    "frontend/src/shell.tsx": "export const x = 1\n",
    "frontend/src/shell.test.tsx": "",
  };
  const r = repo(frontend);
  const spec = affected(r.dir, ["frontend/e2e/ntf-03-waiting.spec.ts"]);
  assert.equal(spec.scope, "narrow");
  assert.deepEqual(spec.commands, ["cd frontend && npm run test:e2e -- e2e/ntf-03-waiting.spec.ts"]);
  // A helper maps to the specs that import it; a source beside vitest keeps vitest.
  const mixed = affected(r.dir, ["frontend/e2e/p4-10-helpers.ts", "frontend/src/shell.tsx"]);
  assert.equal(mixed.scope, "narrow");
  assert.deepEqual(mixed.commands.sort(), [
    "cd frontend && npm run test:e2e -- e2e/ntf-03-waiting.spec.ts",
    "cd frontend && npx vitest run src/shell.test.tsx",
  ]);
  // No script that runs Playwright: npx; no testDir: only an e2e/ dir is Playwright's.
  const bare = repo({
    "package.json": JSON.stringify({ devDependencies: { vitest: "^3" } }),
    "playwright.config.mjs": "export default {}\n",
    "e2e/login.spec.ts": "",
    "src/a.ts": "",
    "src/a.spec.ts": "",
  });
  assert.deepEqual(affected(bare.dir, ["e2e/login.spec.ts", "src/a.ts"]).commands.sort(), [
    "npx playwright test e2e/login.spec.ts",
    "npx vitest run src/a.spec.ts",
  ]);
});

test("node --test: basename match; direct node form when CI runs test files with node", () => {
  const r = repo({
    "package.json": JSON.stringify({ scripts: { test: "node --test tests/" } }),
    "scripts/ledger.mjs": "",
    "tests/ledger.test.mjs": "",
  });
  write(r.dir, { "scripts/ledger.mjs": "// changed\n" });
  let o = run(r.dir, "--base", "HEAD");
  assert.equal(o.code, 0, o.err);
  assert.deepEqual(lines(o.out), ["node --test tests/ledger.test.mjs"]);

  const d = repo({
    ".github/workflows/ledger.yml": "jobs:\n  t:\n    steps:\n      - run: node tests/ledger.test.mjs\n",
    "scripts/ledger.mjs": "",
    "scripts/tracker.mjs": "",
    "tests/ledger.test.mjs": "",
    "tests/enforce.test.mjs": "",
  });
  write(d.dir, { "scripts/ledger.mjs": "// changed\n", "tests/enforce.test.mjs": "// changed\n" });
  o = run(d.dir, "--base", "HEAD");
  assert.equal(o.code, 0, o.err);
  assert.deepEqual(lines(o.out), ["node tests/enforce.test.mjs", "node tests/ledger.test.mjs"]);
  o = run(d.dir, "--files", "scripts/tracker.mjs");
  assert.equal(o.code, 3);
  assert.match(o.err, /scripts\/tracker\.mjs/);
});

test("pytest: foo.py maps to test_foo.py", () => {
  const r = repo({ "pkg/foo.py": "", "tests/test_foo.py": "", "pkg/bar_test.py": "" });
  assert.deepEqual(affected(r.dir, ["pkg/foo.py", "pkg/bar_test.py"]).commands, ["python -m pytest pkg/bar_test.py tests/test_foo.py"]);
});

test("docs-only changes give exit 4, scope none; docs beside code are ignored", () => {
  const r = repo({ "README.md": "", "docs/guide.html": "", "docs/logo.png": "", "notes.txt": "", LICENSE: "", "src/a.ts": "" });
  commit(r.dir, { "README.md": "x", "docs/guide.html": "x", "docs/logo.png": "x", "notes.txt": "x", LICENSE: "x" });
  let o = run(r.dir, "--base", r.base, "--json");
  assert.equal(o.code, 4);
  assert.equal(o.json.scope, "none");
  assert.deepEqual(o.json.commands, []);
  const n = repo({ "scripts/ledger.mjs": "", "tests/ledger.test.mjs": "", "README.md": "" });
  o = run(n.dir, "--files", "README.md,scripts/ledger.mjs");
  assert.equal(o.code, 0, o.err);
  assert.deepEqual(lines(o.out), ["node --test tests/ledger.test.mjs"]);
});

test(".txt and image files outside the root and docs/ are not docs: exit 3", () => {
  const r = repo({ "src/test/resources/expected.txt": "", "src/components/icon.svg": "", "assets/logo.png": "", "src/a.ts": "" });
  for (const f of ["src/test/resources/expected.txt", "src/components/icon.svg", "assets/logo.png"]) {
    const o = run(r.dir, "--files", f);
    assert.equal(o.code, 3, `${f}: ${o.err}`);
  }
});

test("the build loop's .build-loop/ state never widens the scope, from --files or --base", () => {
  const r = repo({ "package.json": JSON.stringify({ scripts: { test: "node --test tests/" } }), "scripts/ledger.mjs": "", "tests/ledger.test.mjs": "", "TODO_WORKFLOW.md": "" });
  let o = run(r.dir, "--files", "TODO_WORKFLOW.md,scripts/ledger.mjs,.build-loop/P1.json,.build-loop/P1/spec.md");
  assert.equal(o.code, 0, o.err);
  assert.deepEqual(lines(o.out), ["node --test tests/ledger.test.mjs"]);
  commit(r.dir, { ".build-loop/P1.json": "{}", "TODO_WORKFLOW.md": "x", "scripts/ledger.mjs": "// changed\n" });
  o = run(r.dir, "--base", r.base);
  assert.equal(o.code, 0, o.err);
  assert.deepEqual(lines(o.out), ["node --test tests/ledger.test.mjs"]);
  o = run(r.dir, "--files", ".build-loop/P1.json");
  assert.equal(o.code, 4, "state alone is nothing testable");
});

test("a test found by basename elsewhere counts only when its place mirrors the source's", () => {
  // JS: tests/auth/index.test.ts is not src/billing/index.ts's test; tests/billing/index.test.ts is.
  const js = repo({
    "package.json": JSON.stringify({ devDependencies: { vitest: "^3" } }),
    "src/billing/index.ts": "",
    "src/auth/index.ts": "",
    "tests/auth/index.test.ts": "",
  });
  let o = run(js.dir, "--files", "src/billing/index.ts");
  assert.equal(o.code, 3, o.out);
  assert.deepEqual(affected(js.dir, ["src/auth/index.ts"]).commands, ["npx vitest run tests/auth/index.test.ts"]);
  // A flat tests/ dir is accepted only when one source has the stem.
  const flat = repo({ "package.json": JSON.stringify({ devDependencies: { vitest: "^3" } }), "src/billing/index.ts": "", "src/auth/index.ts": "", "tests/index.test.ts": "" });
  assert.equal(run(flat.dir, "--files", "src/billing/index.ts").code, 3);

  // pytest: tests/auth/test_utils.py is not app/billing/utils.py's test.
  const py = repo({ "app/billing/utils.py": "", "app/auth/utils.py": "", "tests/auth/test_utils.py": "", "tests/billing/test_utils.py": "" });
  assert.deepEqual(affected(py.dir, ["app/billing/utils.py"]).commands, ["python -m pytest tests/billing/test_utils.py"]);
  const pyWrong = repo({ "app/billing/utils.py": "", "app/auth/utils.py": "", "tests/auth/test_utils.py": "" });
  assert.equal(affected(pyWrong.dir, ["app/billing/utils.py"]).scope, "ci");

  // JVM: a same-named test in an unrelated package is another class's test; a sub-package still counts.
  const jvm = repo({
    "build.gradle": "",
    gradlew: "",
    "src/main/java/com/acme/billing/Utils.java": "",
    "src/test/java/com/acme/auth/UtilsTest.java": "",
  });
  assert.equal(affected(jvm.dir, ["src/main/java/com/acme/billing/Utils.java"]).scope, "ci");
});

test("--json shape", () => {
  const r = repo(gradle);
  const o = run(r.dir, "--files", "app/src/main/java/com/acme/Foo.java", "--json");
  assert.equal(o.code, 0, o.err);
  assert.deepEqual(Object.keys(o.json).sort(), ["commands", "reason", "scope", "tests"]);
  assert.equal(o.json.scope, "narrow");
  assert.deepEqual(o.json.tests, ["app/src/test/java/com/acme/FooTest.java", "app/src/test/java/com/acme/web/FooIT.java"]);
  assert.equal(typeof o.json.reason, "string");
});

test("Windows-style backslash paths, relative and absolute", () => {
  const r = repo(gradle);
  const abs = join(r.dir, "app", "src", "main", "java", "com", "acme", "Foo.java").replace(/\//g, "\\");
  for (const f of ["app\\src\\main\\java\\com\\acme\\Foo.java", ".\\app\\src\\main\\java\\com\\acme\\Foo.java", ...(process.platform === "win32" ? [abs] : [])]) {
    const o = run(r.dir, "--files", f);
    assert.equal(o.code, 0, `${f}: ${o.err}`);
    assert.deepEqual(lines(o.out), ["./gradlew :app:test --tests com.acme.FooTest --tests com.acme.web.FooIT"]);
  }
});

test("bad arguments give exit 2", () => {
  const r = repo({ "a.md": "" });
  assert.equal(run(r.dir).code, 2);
  assert.equal(run(r.dir, "--base", "HEAD", "--files", "a.md").code, 2);
  assert.equal(run(r.dir, "--nope").code, 2);
  assert.equal(run(r.dir, "--base").code, 2);
  assert.equal(run(r.dir, "--base", "no-such-ref").code, 2);
});

#!/usr/bin/env node
// Maps a set of changed files to the narrowest test command(s) for a repo, so a build-loop stage runs only the
// affected tests. No answer of this script means "run the full suite": that is CI's job. It never runs the tests and
// never touches the network.
//
//   node scripts/affected-tests.mjs --base <ref>        changed = git diff --name-only <ref>...HEAD, plus uncommitted
//                                                       and untracked files
//   node scripts/affected-tests.mjs --files a,b,...     changed = those paths (repo-relative or absolute; "\" or "/")
//                                                       (either way, paths under .build-loop/ are ignored)
//   --repo <path>      the repo (default: cwd)
//   --json             one JSON document: {scope: "narrow"|"fallback"|"ci"|"none", commands: [...], tests: [...], reason}
//
// Text output: the command(s) to run, one per line (scope narrow or fallback); the reason goes to stderr (for
// fallback too, so the stage can say why the scope is what it is).
// Exit codes:
//   0  run the printed commands, and nothing more. Scope "narrow": every changed file maps to a test. Scope
//      "fallback": some changed file maps to none (a class whose tests are not named after it, a build/config/CI
//      file, a deleted file, an unknown file), so the commands hold (1) the tests that did map, which includes every
//      test the change set adds or changes, and (2) the tests beside each unmapped source: for a JVM class the test
//      classes in its own package under src/test, for JS/TS and Python the test files in the source's dir, in a
//      tests/ test/ __tests__/ dir right under it, or in a test dir that mirrors it (src/billing/x.ts ->
//      tests/billing/*). A flat test dir is the whole suite and never counts. The reason names each unmapped file
//      and the ones with no test nearby, which are left to CI.
//   3  nothing to run locally, scope "ci": no changed file maps to a test and none has a test nearby (an unknown
//      ecosystem, a lone build/config/CI file). Run no tests, say so in the report; CI's full suite covers it.
//   4  nothing testable changed (docs only, or no changes): scope "none"
//   2  bad arguments (unknown flag, neither or both of --base/--files, a ref git does not know)
//
// Mappers, picked per changed file from the build files at the repo root or in the file's module/package dir:
//   Gradle / Maven   src/main/(java|kotlin)/a/b/Foo.java -> FooTest, FooTests, FooIT, FooIntegrationTest under the
//                    module's src/test/(java|kotlin); a changed test maps to itself. A class with no test of its
//                    own name is covered by a test class (*Test, *Tests, *IT, *IntegrationTest) that the same change
//                    set creates or changes in the class's package or one under it: a new class and its new test
//                    (WaitingController + WaitingTests) run that test. Flyway migrations
//                    (src/main/resources/db/migration/V*__*.sql) -> test classes named *Migration* or *Flyway*,
//                    tests that mention V<version> or the description's distinctive tokens; none -> unmapped.
//   vitest / jest    foo.ts -> foo.test.ts, foo.spec.ts, __tests__/foo.*, tests/**/foo.test.*; run from the nearest
//                    package.json dir
//   node --test      scripts/ledger.mjs -> tests/ledger.test.mjs; "node tests/x.test.mjs" when the repo's CI or
//                    package.json runs test files directly with node
//   pytest           foo.py -> test_foo.py, foo_test.py
//   Playwright       a test file that Playwright owns maps to itself, run with the repo's Playwright command limited to
//                    that file: "npm run <script> -- e2e/x.spec.ts" from the config's dir when a package.json script runs
//                    "playwright test" (test:e2e first), else "npx playwright test e2e/x.spec.ts". Playwright owns a file
//                    when a playwright.config.* sits in its dir or one above, within the package, and the file is under
//                    the config's testDir, or under an e2e/ dir when the config names none. A changed helper there maps
//                    to the specs beside it that import it. Vitest and jest never get a Playwright spec (vitest
//                    excludes e2e/** in such a repo, so it would find no test file and exit 1).
// A test found by name away from its source must mirror the source's place: a JVM test in the class's package or
// one under it; a JS or Python test under the source's dir, or in a test dir whose path (tests/ segments taken out)
// ends with the source's dir (src/billing/x.ts -> tests/billing/x.test.ts), or in a flat test dir when no other source
// shares the name. Anything else is another file's test, so the source has none: it is unmapped (fallback or exit 3).
// Docs: markdown anywhere, plus .txt and images only at the repo root or under docs/.
//
// Its own test: node tests/affected-tests.test.mjs (temp fixture repos only; no Claude, no network).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const EXIT = { narrow: 0, fallback: 0, args: 2, ci: 3, none: 4 };

const DOC_EXT = /\.(md|mdx|markdown|rst|adoc)$/i;
// Text and image files are docs only at the repo root or under docs/; elsewhere they may be a test fixture, a
// resource a test reads, or an asset a component imports.
const DOC_ASSET_EXT = /\.(txt|png|jpe?g|gif|svg|webp|ico|bmp|avif)$/i;
const DOC_NAME = /^(LICEN[CS]E|NOTICE|CHANGELOG|AUTHORS|CONTRIBUTORS|CODEOWNERS)(\..*)?$/i;
const BUILD_NAME = new Set([
  "package.json", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "pnpm-workspace.yaml",
  "bun.lockb", "bun.lock", "lerna.json", "nx.json", "turbo.json", ".npmrc", ".nvmrc", ".node-version",
  "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts", "gradle.properties", "gradlew",
  "gradlew.bat", "libs.versions.toml", "pom.xml", "mvnw", "mvnw.cmd",
  "jsconfig.json", ".babelrc", "requirements.txt", "pyproject.toml", "setup.py", "setup.cfg", "Pipfile",
  "Pipfile.lock", "poetry.lock", "uv.lock", "conftest.py", "pytest.ini", "tox.ini", "CMakeLists.txt", "Makefile",
  "Dockerfile", "docker-compose.yml", "docker-compose.yaml", "Jenkinsfile", ".gitlab-ci.yml", "azure-pipelines.yml",
]);
const BUILD_PATTERN = [
  /^tsconfig.*\.json$/, /^(vite|vitest|jest|babel|webpack|rollup|esbuild)\.(config|workspace)\.[cm]?[jt]s$/,
  /^requirements.*\.txt$/, /^\.eslintrc/, /^eslint\.config\./,
];
const BUILD_DIR = /(^|\/)(\.github|\.circleci|\.gradle|gradle\/wrapper|\.mvn)\//;
const SPRING_CONFIG = /(^|\/)src\/main\/resources\/(application|bootstrap)[^/]*\.(ya?ml|properties)$/;
const FLYWAY = /(?:^|\/)src\/main\/resources\/db\/migration\/(?:[^/]+\/)*[VR]([^/]*?)__([^/]+)\.sql$/; // V1_1__x: Flyway reads "_" in a version as "."
const JVM_MAIN = /(?:^|\/)src\/main\/(java|kotlin)\/.+\.(java|kt)$/;
const JVM_TEST = /(?:^|\/)src\/test\/(java|kotlin)\/.+\.(java|kt)$/;
const JVM_SUFFIXES = ["Test", "Tests", "IT", "IntegrationTest"];
const JS_EXT = /\.(m|c)?(j|t)sx?$/;
const JS_TEST = /(\.(test|spec)\.[cm]?[jt]sx?$)|((^|\/)__tests__\/)/;
const PY_TEST = /(^|\/)(test_[^/]+|[^/]+_test)\.py$/;
const SKIP_DIRS = new Set(["node_modules", ".git", "build", "target", "dist", "out", ".gradle", ".venv", "venv",
  "__pycache__", ".next", "coverage", ".idea"]);

const posix = (p) => p.replace(/\\/g, "/");
const base = (p) => p.slice(p.lastIndexOf("/") + 1);

// Which JVM tests a Flyway migration V<version>__<desc>.sql selects. A test is picked when:
//   - its class name contains Migration or Flyway, or
//   - its name or text mentions the version as a whole token (V15, not V150), or
//   - its text holds the description verbatim (insert_invoice_template), or
//   - it mentions the description's distinctive tokens: all of them when there are two or more (case-insensitive, in
//     the name or text), or the single one in its class name. Verbs and generic words (insert, add, seed, data, ...)
//     are not distinctive, so a word like "Template" alone no longer selects every test that says it.
const MIGRATION_STOP = new Set(
  "insert inserts update updates add adds create alter drop delete remove rename seed seeds seeding data table tables row rows column columns index values value into from for with and the new initial init default migration migrate fix".split(" "),
);
function migrationMatcher(version, desc) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const versions = version ? [...new Set([version, version.replace(/\./g, "_"), version.replace(/_/g, ".")])] : [];
  const versionRe = versions.length ? new RegExp(`(?<![A-Za-z0-9])V(?:${versions.map(esc).join("|")})(?![0-9])`) : null;
  const tokens = desc
    .toLowerCase()
    .split(/[_\-\s.]+/)
    .filter((w) => w.length >= 3 && !MIGRATION_STOP.has(w) && !/^\d+$/.test(w));
  return (name, text) => {
    if (/Migration|Flyway/.test(name)) return true;
    if (versionRe && (versionRe.test(name) || versionRe.test(text))) return true;
    if (desc && text.includes(desc)) return true;
    if (tokens.length >= 2) {
      const hay = `${name}\n${text}`.toLowerCase();
      return tokens.every((w) => hay.includes(w));
    }
    return tokens.length === 1 && name.toLowerCase().includes(tokens[0]);
  };
}
const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const joinRel = (...parts) => parts.filter(Boolean).join("/");
const uniq = (a) => [...new Set(a)];

// ---------- arguments ----------
export function parseArgs(argv) {
  const o = { base: null, files: null, repo: process.cwd(), json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--base") o.base = val();
    else if (a === "--files") o.files = val().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--repo") o.repo = val();
    else if (a === "--json") o.json = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if ((o.base === null) === (o.files === null)) throw new Error("give exactly one of --base <ref> or --files <a,b,...>");
  if (o.files && !o.files.length) throw new Error("--files is empty");
  o.repo = resolve(o.repo);
  if (!existsSync(o.repo) || !statSync(o.repo).isDirectory()) throw new Error(`--repo is not a directory: ${o.repo}`);
  return o;
}

// ---------- changed files ----------
function git(repo, args) {
  const r = spawnSync("git", ["-c", "core.quotepath=off", "-C", repo, ...args], { encoding: "utf8" });
  if (r.error) throw new Error(`git could not run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${(r.stderr || "").trim()}`);
  return r.stdout.split(/\r?\n/).filter(Boolean);
}

// The build loop's resume state (.build-loop/<id>.json and its artifacts) is bookkeeping on the task branch, never
// something a test covers.
const LOOP_STATE = /^\.build-loop(\/|$)/;
export const dropLoopState = (files) => files.filter((f) => !LOOP_STATE.test(f));

export function changedFromGit(repo, ref) {
  return dropLoopState(
    uniq([
      ...git(repo, ["diff", "--name-only", "--relative", `${ref}...HEAD`, "--"]),
      ...git(repo, ["diff", "--name-only", "--relative", "HEAD", "--"]),
      ...git(repo, ["ls-files", "--others", "--exclude-standard"]),
    ].map(posix)),
  );
}

// A path as given (relative to the repo or absolute, either slash) -> repo-relative with "/".
export function normalizePath(repo, p) {
  let s = posix(p.trim()).replace(/^\.\//, "");
  if (isAbsolute(s) || /^[A-Za-z]:\//.test(s)) s = posix(relative(repo, resolve(s)));
  return s.replace(/^\.\//, "");
}

// ---------- the file system, cached ----------
function makeFs(repo) {
  const listCache = new Map();
  const textCache = new Map();
  const abs = (rel) => (rel ? join(repo, ...rel.split("/")) : repo);
  const exists = (rel) => existsSync(abs(rel));
  const isDir = (rel) => {
    try {
      return statSync(abs(rel)).isDirectory();
    } catch {
      return false;
    }
  };
  // Every file under rel (repo-relative, "/"), skipping build output and dependency dirs.
  const list = (rel) => {
    if (listCache.has(rel)) return listCache.get(rel);
    const out = [];
    const walk = (d) => {
      let ents;
      try {
        ents = readdirSync(abs(d), { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of ents) {
        const r = joinRel(d, e.name);
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name)) walk(r);
        } else out.push(r);
      }
    };
    walk(rel);
    listCache.set(rel, out);
    return out;
  };
  const text = (rel) => {
    if (!textCache.has(rel)) {
      try {
        textCache.set(rel, readFileSync(abs(rel), "utf8"));
      } catch {
        textCache.set(rel, "");
      }
    }
    return textCache.get(rel);
  };
  const json = (rel) => {
    try {
      return JSON.parse(text(rel));
    } catch {
      return null;
    }
  };
  return { exists, isDir, list, text, json };
}

// Ancestors of a repo-relative dir, nearest first, ending with the repo root ("").
function ancestors(dir) {
  const out = [];
  let d = dir;
  for (;;) {
    out.push(d);
    if (!d) return out;
    d = dirOf(d);
  }
}

const cdPrefix = (dir) => (dir ? `cd ${dir} && ` : "");

// ---------- JVM: Gradle and Maven ----------
const GRADLE_MARKERS = ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts", "gradlew", "gradlew.bat"];

function jvmBuild(fs, moduleDir, platform) {
  const chain = ancestors(moduleDir);
  const near = chain.find((d) => GRADLE_MARKERS.some((m) => fs.exists(joinRel(d, m))) || fs.exists(joinRel(d, "pom.xml")));
  if (near === undefined) return null;
  const tool = GRADLE_MARKERS.some((m) => fs.exists(joinRel(near, m))) ? "gradle" : "maven";
  const has = (d) => (tool === "gradle" ? GRADLE_MARKERS.some((m) => fs.exists(joinRel(d, m))) : fs.exists(joinRel(d, "pom.xml")));
  const root = [...chain].reverse().find(has); // the outermost build dir between the module and the repo root
  const module = moduleDir === root ? "" : root ? moduleDir.slice(root.length + 1) : moduleDir;
  let cmd;
  if (tool === "gradle") {
    const sh = fs.exists(joinRel(root, "gradlew"));
    const bat = fs.exists(joinRel(root, "gradlew.bat"));
    cmd = platform === "win32" && bat && !sh ? "gradlew.bat" : sh || bat ? "./gradlew" : "gradle";
  } else cmd = fs.exists(joinRel(root, "mvnw")) ? "./mvnw" : "mvn";
  return { tool, root, module, cmd };
}

function jvmTestRoots(fs, moduleDir) {
  return ["java", "kotlin"].map((l) => joinRel(moduleDir, "src/test", l)).filter((d) => fs.isDir(d));
}

function fqcn(testRoot, file) {
  return file.slice(testRoot.length + 1).replace(/\.(java|kt)$/, "").split("/").join(".");
}

function jvmCommand(b, classes) {
  if (b.tool === "gradle") {
    const task = b.module ? `:${b.module.split("/").join(":")}:test` : "test";
    return `${cdPrefix(b.root)}${b.cmd} ${task} ${classes.map((c) => `--tests ${c.fqcn}`).join(" ")}`;
  }
  const pl = b.module ? ` -pl ${b.module}` : "";
  return `${cdPrefix(b.root)}${b.cmd} -q${pl} test -Dtest=${uniq(classes.map((c) => c.simple)).join(",")}`;
}

// ---------- JS/TS ----------
function jsRunner(fs, pkgDir, repoUsesDirectNode) {
  for (const d of uniq([pkgDir, ""])) {
    const pkg = d === null ? null : fs.json(joinRel(d, "package.json"));
    if (!pkg) continue;
    const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
    const test = String((pkg.scripts && pkg.scripts.test) || "");
    if ("vitest" in deps || /\bvitest\b/.test(test)) return { kind: "vitest", dir: d };
    if ("jest" in deps || /\bjest\b/.test(test)) return { kind: "jest", dir: d };
    if (/\bnode\b[^&|;]*--test\b/.test(test)) return { kind: "node", dir: d };
    if (/\bnode\s+\S+\.test\.[cm]?[jt]s\b/.test(test)) return { kind: "node-direct", dir: d };
  }
  const hasNodeTests = ["tests", "test"].some((t) => fs.list(t).some((f) => /\.test\.[cm]?[jt]s$/.test(f)));
  if (hasNodeTests) return { kind: repoUsesDirectNode ? "node-direct" : "node", dir: "" };
  return null;
}

// True when the repo's CI or root package.json runs a test file straight with node: "node tests/x.test.mjs".
function usesDirectNode(fs) {
  const direct = /(^|[\s"'`])node\s+(?!--)\S*\.test\.[cm]?[jt]s\b/m;
  const ci = fs.list(".github/workflows").filter((f) => /\.ya?ml$/.test(f));
  if (ci.some((f) => direct.test(fs.text(f)))) return true;
  const pkg = fs.json("package.json");
  return !!(pkg && pkg.scripts && Object.values(pkg.scripts).some((s) => direct.test(String(s))));
}

// A test found by basename away from its source counts only when its place mirrors the source's (both relative to
// root): the test sits under the source's dir, or its dir with the test-dir segments (tests, test, __tests__) taken
// out is a trailing part of the source's dir. A flat test dir (nothing left after that) counts only when no other
// source file shares the stem (sameStem: how many sources have it). tests/auth/index.test.ts is not
// src/billing/index.ts's test.
const TEST_SEG = new Set(["tests", "test", "__tests__"]);
function mirrors(srcDir, testDir, root, sameStem) {
  const strip = (d) => (root && (d === root || d.startsWith(root + "/")) ? d.slice(root.length).replace(/^\//, "") : d);
  const src = strip(srcDir);
  const t = strip(testDir);
  if (t === src || (src && t.startsWith(src + "/"))) return true;
  const key = t.split("/").filter((s) => s && !TEST_SEG.has(s)).join("/");
  if (!key) return sameStem <= 1;
  return src === key || src.endsWith("/" + key);
}

// Fallback neighbours of a source with no test of its own name: a test file in the source's dir, in a test dir right
// under it, or in a test dir that mirrors it (src/billing/x.ts -> tests/billing/*). A flat test dir (tests/ at the
// root) is the whole suite, so it never counts.
function nearby(srcDir, testDir, root) {
  const strip = (d) => (root && (d === root || d.startsWith(root + "/")) ? d.slice(root.length).replace(/^\//, "") : d);
  const src = strip(srcDir);
  const segs = strip(testDir).split("/").filter(Boolean);
  if (segs.join("/") === src) return true;
  if (!segs.some((s) => TEST_SEG.has(s))) return false;
  const key = segs.filter((s) => !TEST_SEG.has(s)).join("/");
  return Boolean(key) && (src === key || src.endsWith("/" + key));
}

function jsTestsFor(fs, file, runnerDir) {
  const dir = dirOf(file);
  const stem = base(file).replace(JS_EXT, "");
  const isTestOf = (f) => {
    const b = base(f);
    return b.startsWith(stem + ".") && /\.(test|spec)\.[cm]?[jt]sx?$/.test(b);
  };
  const sameDir = fs.list(dir).filter((f) => dirOf(f) === dir && isTestOf(f));
  const underTests = fs.list(joinRel(dir, "__tests__")).filter((f) => base(f).startsWith(stem + ".") && JS_EXT.test(f));
  const sameStem = fs
    .list(runnerDir || "")
    .filter((f) => JS_EXT.test(f) && !JS_TEST.test(f) && base(f).replace(JS_EXT, "") === stem && !f.split("/").some((s) => TEST_SEG.has(s))).length;
  const inTestDirs = ["tests", "test", "__tests__"].flatMap((t) =>
    fs.list(joinRel(runnerDir, t)).filter((f) => isTestOf(f) && mirrors(dir, dirOf(f), runnerDir || "", sameStem)),
  );
  return uniq([...sameDir, ...underTests, ...inTestDirs]).filter((t) => !playwrightFor(fs, t));
}

// ---------- Playwright ----------
const PW_CONFIGS = ["ts", "js", "mjs", "cjs", "mts", "cts"].map((x) => `playwright.config.${x}`);

// The Playwright setup that owns `file`, or null: {dir, testRoot, command(files)}. A testDir of "." claims the whole
// package, as vitest's tests do, so it counts as no testDir: then only a file under an e2e/ dir is Playwright's.
function playwrightFor(fs, file) {
  const pkgDir = ancestors(dirOf(file)).find((d) => fs.exists(joinRel(d, "package.json")));
  for (const d of ancestors(dirOf(file))) {
    const config = PW_CONFIGS.map((c) => joinRel(d, c)).find((c) => fs.exists(c));
    if (config) {
      const m = fs.text(config).match(/\btestDir\s*:\s*["'`]([^"'`]+)["'`]/);
      const testDir = (m && posix(m[1]).replace(/^\.\/?/, "").replace(/\/$/, "")) || null;
      const rel = d ? file.slice(d.length + 1) : file;
      const owned = testDir ? rel.startsWith(testDir + "/") : rel.split("/").slice(0, -1).includes("e2e");
      if (!owned) return null;
      const pkg = fs.json(joinRel(d, "package.json"));
      const scripts = (pkg && pkg.scripts) || {};
      const runs = Object.keys(scripts).filter((k) => /\bplaywright\s+test\b/.test(String(scripts[k])));
      const script = runs.includes("test:e2e") ? "test:e2e" : runs[0];
      return {
        dir: d,
        testRoot: testDir ? joinRel(d, testDir) : null,
        command: (files) => {
          const args = files.map((f) => (d ? f.slice(d.length + 1) : f)).join(" ");
          return `${cdPrefix(d)}${script ? `npm run ${script} -- ${args}` : `npx playwright test ${args}`}`;
        },
      };
    }
    if (d === pkgDir) return null; // a config above the file's own package is another package's
  }
  return null;
}

function jsCommand(runner, tests) {
  if (runner.kind === "playwright") return [runner.pw.command(tests)];
  const rel = tests.map((t) => (runner.dir ? t.slice(runner.dir.length + 1) : t));
  const cd = cdPrefix(runner.dir);
  if (runner.kind === "vitest") return [`${cd}npx vitest run ${rel.join(" ")}`];
  if (runner.kind === "jest") return [`${cd}npx jest ${rel.join(" ")}`];
  if (runner.kind === "node") return [`${cd}node --test ${rel.join(" ")}`];
  return rel.map((t) => `${cd}node ${t}`);
}

// ---------- classification ----------
const isDoc = (f) => DOC_EXT.test(f) || (DOC_ASSET_EXT.test(f) && (!f.includes("/") || f.startsWith("docs/"))) || DOC_NAME.test(base(f)) || /^docs\//.test(f);
const isBuild = (f) => BUILD_NAME.has(base(f)) || BUILD_PATTERN.some((r) => r.test(base(f))) || BUILD_DIR.test(f) || SPRING_CONFIG.test(f);

export function affected(repo, files, { platform = process.platform } = {}) {
  const fs = makeFs(repo);
  // A changed file with no test mapped to it. The loop goes on, so the files that do map still get their tests; the
  // unmapped ones get their neighbours at the end (scope "fallback"), never the full suite.
  const missed = []; // {file, reason}
  const miss = (file, reason) => missed.push({ file, reason });
  if (!files.length) return { scope: "none", commands: [], tests: [], reason: "no changed files" };

  // Build/config files first: requirements.txt or CMakeLists.txt must not pass as docs.
  const builds = files.filter(isBuild);
  for (const f of builds) miss(f, "build, config or CI file changed");
  const code = files.filter((f) => !isBuild(f) && !isDoc(f));
  if (!code.length && !builds.length) return { scope: "none", commands: [], tests: [], reason: `docs only: ${files.join(", ")}` };

  const directNode = usesDirectNode(fs);
  const jvm = new Map(); // build key -> {build, classes}
  const js = new Map(); // runner key -> {runner, tests}
  const py = [];
  const addJvm = (b, testRoot, file) => {
    const key = `${b.tool}|${b.root}|${b.module}`;
    if (!jvm.has(key)) jvm.set(key, { build: b, classes: new Map() });
    const name = fqcn(testRoot, file);
    jvm.get(key).classes.set(name, { fqcn: name, simple: name.slice(name.lastIndexOf(".") + 1), file });
  };

  for (const f of code) {
    if (!fs.exists(f)) {
      miss(f, "deleted or missing file");
      continue;
    }

    const mig = f.match(FLYWAY);
    if (mig) {
      const moduleDir = f.slice(0, mig.index);
      const b = jvmBuild(fs, moduleDir, platform);
      const [, version, desc] = mig;
      const pick = migrationMatcher(version, desc);
      let found = 0;
      if (b) {
        for (const root of jvmTestRoots(fs, moduleDir)) {
          for (const t of fs.list(root).filter((x) => /\.(java|kt)$/.test(x))) {
            if (pick(base(t).replace(/\.(java|kt)$/, ""), fs.text(t))) {
              addJvm(b, root, t);
              found++;
            }
          }
        }
      }
      if (!found) miss(f, "no migration test found");
      continue;
    }

    const main = f.match(JVM_MAIN);
    const test = !main && f.match(JVM_TEST);
    if (main || test) {
      const moduleDir = f.slice(0, (main || test).index);
      const b = jvmBuild(fs, moduleDir, platform);
      if (!b) {
        miss(f, "no Gradle or Maven build found");
        continue;
      }
      const roots = jvmTestRoots(fs, moduleDir);
      if (test) {
        addJvm(b, joinRel(moduleDir, "src/test", test[1]), f);
        continue;
      }
      const cls = base(f).replace(/\.(java|kt)$/, "");
      const wanted = new Set(JVM_SUFFIXES.flatMap((s) => [`${cls}${s}.java`, `${cls}${s}.kt`]));
      // The test's package is the class's package or one under it; a same-named test elsewhere tests another class.
      const pkg = dirOf(f.slice(f.indexOf(`src/main/${main[1]}/`) + `src/main/${main[1]}/`.length));
      const inPkg = (root, t) => {
        const tp = dirOf(t.slice(root.length + 1));
        return tp === pkg || (pkg ? tp.startsWith(pkg + "/") : false);
      };
      let found = 0;
      for (const root of roots) {
        for (const t of fs.list(root).filter((x) => wanted.has(base(x)) && inPkg(root, x))) {
          addJvm(b, root, t);
          found++;
        }
      }
      // A new class often comes with a test that is not named after it (WaitingController + WaitingTests). A test
      // class the change set itself touches in the class's package, or one under it, is that class's test; it is
      // in the run already, because a changed test maps to itself.
      const isPaired = (root, t) => t.startsWith(root + "/") && JVM_SUFFIXES.some((x) => new RegExp(`${x}\\.(java|kt)$`).test(t)) && fs.exists(t) && inPkg(root, t);
      if (!found && !roots.some((root) => code.some((t) => isPaired(root, t)))) miss(f, "no test found");
      continue;
    }

    const pw = JS_EXT.test(f) && playwrightFor(fs, f);
    if (pw) {
      // A spec maps to itself; a helper to the specs beside it (or under the testDir) that import it by its stem.
      const stem = base(f).replace(JS_EXT, "");
      const specs = JS_TEST.test(f)
        ? [f]
        : fs
            .list(pw.testRoot ?? dirOf(f))
            .filter((t) => t !== f && JS_TEST.test(t) && new RegExp(`["'\`][^"'\`]*/${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\.[cm]?[jt]sx?)?["'\`]`).test(fs.text(t)));
      if (!specs.length) {
        miss(f, "no Playwright spec imports it");
        continue;
      }
      const key = `playwright|${pw.dir}`;
      if (!js.has(key)) js.set(key, { runner: { kind: "playwright", dir: pw.dir, pw }, tests: [] });
      js.get(key).tests.push(...specs);
      continue;
    }

    if (JS_EXT.test(f)) {
      const pkgDir = ancestors(dirOf(f)).find((d) => fs.exists(joinRel(d, "package.json")));
      const runner = jsRunner(fs, pkgDir === undefined ? null : pkgDir, directNode);
      if (!runner) {
        miss(f, "no vitest, jest or node --test setup found");
        continue;
      }
      const tests = JS_TEST.test(f) ? [f] : jsTestsFor(fs, f, runner.dir);
      if (!tests.length) {
        miss(f, "no test found");
        continue;
      }
      const key = `${runner.kind}|${runner.dir}`;
      if (!js.has(key)) js.set(key, { runner, tests: [] });
      js.get(key).tests.push(...tests);
      continue;
    }

    if (f.endsWith(".py")) {
      if (PY_TEST.test(f)) {
        py.push(f);
        continue;
      }
      const stem = base(f).slice(0, -3);
      const all = fs.list("").filter((t) => t.endsWith(".py"));
      const sameStem = all.filter((t) => base(t) === `${stem}.py` && !PY_TEST.test(t) && !t.split("/").some((s) => TEST_SEG.has(s))).length;
      const tests = all.filter((t) => (base(t) === `test_${stem}.py` || base(t) === `${stem}_test.py`) && mirrors(dirOf(f), dirOf(t), "", sameStem));
      if (!tests.length) miss(f, "no test found");
      py.push(...tests);
      continue;
    }

    miss(f, "no test mapping");
  }

  // Fallback: the tests beside each unmapped source, by its path (so a deleted source still finds its package).
  const jvmTestClass = new RegExp(`(${JVM_SUFFIXES.join("|")})\\.(java|kt)$`);
  const beside = (f) => {
    const main = f.match(JVM_MAIN);
    if (main) {
      const moduleDir = f.slice(0, main.index);
      const b = jvmBuild(fs, moduleDir, platform);
      if (!b) return 0;
      const pkg = dirOf(f.slice(f.indexOf(`src/main/${main[1]}/`) + `src/main/${main[1]}/`.length));
      let found = 0;
      for (const root of jvmTestRoots(fs, moduleDir)) {
        const dir = joinRel(root, pkg);
        for (const t of fs.list(dir).filter((x) => dirOf(x) === dir && jvmTestClass.test(x))) {
          addJvm(b, root, t);
          found++;
        }
      }
      return found;
    }
    if (FLYWAY.test(f) || isBuild(f)) return 0;
    if (JS_EXT.test(f) && !JS_TEST.test(f)) {
      const pkgDir = ancestors(dirOf(f)).find((d) => fs.exists(joinRel(d, "package.json")));
      const runner = jsRunner(fs, pkgDir === undefined ? null : pkgDir, directNode);
      if (!runner) return 0;
      const tests = fs.list(runner.dir || "").filter((t) => JS_EXT.test(t) && JS_TEST.test(t) && nearby(dirOf(f), dirOf(t), runner.dir || "") && !playwrightFor(fs, t));
      if (!tests.length) return 0;
      const key = `${runner.kind}|${runner.dir}`;
      if (!js.has(key)) js.set(key, { runner, tests: [] });
      js.get(key).tests.push(...tests);
      return tests.length;
    }
    if (f.endsWith(".py") && !PY_TEST.test(f)) {
      const tests = fs.list("").filter((t) => PY_TEST.test(t) && nearby(dirOf(f), dirOf(t), ""));
      py.push(...tests);
      return tests.length;
    }
    return 0;
  };
  const leftToCi = missed.filter((m) => !beside(m.file)).map((m) => m.file);

  const commands = [];
  const tests = [];
  for (const { build: b, classes } of jvm.values()) {
    const cs = [...classes.values()].sort((x, y) => x.fqcn.localeCompare(y.fqcn));
    commands.push(jvmCommand(b, cs));
    tests.push(...cs.map((c) => c.file));
  }
  for (const { runner, tests: t } of js.values()) {
    const ts = uniq(t).sort();
    commands.push(...jsCommand(runner, ts));
    tests.push(...ts);
  }
  if (py.length) {
    const ts = uniq(py).sort();
    commands.push(`python -m pytest ${ts.join(" ")}`);
    tests.push(...ts);
  }
  const all = uniq(tests);
  if (!missed.length) return { scope: "narrow", commands: uniq(commands), tests: all, reason: `${all.length} test file(s) cover ${code.length} changed file(s)` };
  const why = missed.map((m) => `${m.reason} for ${m.file}`).join("; ");
  if (!all.length) return { scope: "ci", commands: [], tests: [], reason: `${why}; no test maps to the change and none sits beside it, so nothing runs locally: leave it to CI` };
  return {
    scope: "fallback",
    commands: uniq(commands),
    tests: all,
    reason: `${why}; running the ${all.length} test file(s) the change set touches or that sit beside the changed sources${leftToCi.length ? `; no test nearby, left to CI: ${leftToCi.join(", ")}` : ""}`,
  };
}

// ---------- CLI ----------
function main(argv) {
  let o;
  let files;
  try {
    o = parseArgs(argv);
    files = o.files ? dropLoopState(uniq(o.files.map((f) => normalizePath(o.repo, f)))) : changedFromGit(o.repo, o.base);
  } catch (e) {
    process.stderr.write(`affected-tests: ${e.message}\n`);
    return EXIT.args;
  }
  const r = affected(o.repo, files);
  if (o.json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
  else if (r.scope === "narrow" || r.scope === "fallback") process.stdout.write(r.commands.join("\n") + "\n");
  if (!o.json && r.scope !== "narrow") process.stderr.write(`affected-tests: ${r.scope}: ${r.reason}\n`);
  return EXIT[r.scope];
}

const self = fileURLToPath(import.meta.url);
const same = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
if (process.argv[1] && same(resolve(process.argv[1]), self)) process.exitCode = main(process.argv.slice(2));

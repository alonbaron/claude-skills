#!/usr/bin/env node
// The limits of an improve run: the guard's improve stage, the diff rules the launcher and CI share, and the ledger
// summary that may leave the PC. No Claude calls, no network.   node --test tests/improve-limits.test.mjs

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkFiles, onlyAddsRows } from "../scripts/improve-limits.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "alon-skills-limits-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const env = { ...process.env, GIT_CONFIG_GLOBAL: join(tmp, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
for (const k of ["ALON_SKILLS_GUARD", "ALON_SKILLS_STAGE", "ALON_SKILLS_ROOT", "ALON_SKILLS_ALLOW_FULL_SUITE"]) delete env[k];
writeFileSync(env.GIT_CONFIG_GLOBAL, "[user]\n\tname = test\n\temail = test@example.invalid\n");
const repo = join(tmp, "repo");
const put = (path, text) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};
const git = (...args) => {
  const r = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
for (const p of ["evals/pony/old/prompt.md", "evals/pony/old/graders/a.md", "evals/rejected-changes.md", "tests/a.test.mjs", "tests/fixtures/one/x.txt", "scripts/a.mjs", "scripts/improve.mjs", "hooks/guard.mjs", ".github/workflows/ci.yml", "skills/pony/SKILL.md", "docs/README.md", "package.json", "pkg/rows_test.go", "spec/rows_spec.rb", "src/RowsTests.cs"]) put(p, "x\n");
git("init", "-q", "-b", "main");
git("add", "-A");
git("commit", "-q", "-m", "init");
git("switch", "-q", "-c", "improve/x");

function guard(tool, input, stage = "improve") {
  const r = spawnSync(process.execPath, [join(root, "hooks", "guard.mjs")], {
    input: JSON.stringify({ cwd: repo, tool_name: tool, tool_input: input, transcript_path: join(tmp, "none.jsonl") }),
    env: { ...env, ALON_SKILLS_GUARD: "1", ALON_SKILLS_STAGE: stage },
    encoding: "utf8",
  });
  return r.status === 2 ? r.stderr.trim() : r.status === 0 ? null : `exit ${r.status}: ${r.stderr}`;
}
const write = (path) => ["Write", { file_path: join(repo, path), content: "x" }];
const edit = (path) => ["Edit", { file_path: join(repo, path), old_string: "x", new_string: "y" }];
const sh = (command) => ["Bash", { command }];

const OUT = join(homedir(), "alon-skills-outside.txt").replace(/\\/g, "/");
test("the improve stage is refused every change to its own measure, and every way to publish", () => {
  for (const [call, why] of [
    [edit("evals/pony/old/graders/a.md"), /may not change/],
    [write("evals/pony/old/graders/b.md"), /may not change/], // a new grader inside an existing case
    [edit("tests/a.test.mjs"), /may not change/],
    [write("tests/fixtures/one/y.txt"), /may not change/],
    [edit("hooks/guard.mjs"), /may not change/],
    [edit("scripts/improve.mjs"), /may not change/],
    [write(".github/workflows/new.yml"), /may not change/],
    [sh("sed -i s/x/y/ evals/pony/old/graders/a.md"), /may not change/],
    [sh("rm -rf evals/pony/old"), /may not change/],
    [sh("echo x > tests/a.test.mjs"), /may not change/],
    [sh("cd evals/pony && rm old/prompt.md"), /may not change/],
    [sh("git rm tests/a.test.mjs"), /may not change/],
    [sh("git push origin improve/x"), /never publishes/],
    [sh("git tag v9"), /never publishes/],
    [sh("gh pr merge 1 --merge"), /no GitHub access/],
    [sh("bash -c 'gh pr create'"), /no GitHub access/],
    [["Write", { file_path: join(homedir(), "alon-skills-outside.txt"), content: "x" }], /only in its own clone/],
    [sh(`echo x > "${join(homedir(), "alon-skills-outside.txt").replace(/\\/g, "/")}"`), /only in its own clone/],
    [sh("git commit --no-verify -m x"), /--no-verify/],
    [sh("rm -rf tests"), /may not change/],
    [sh("rm -rf evals/*"), /may not change/],
    [sh("mv tests old"), /may not change/],
    [edit("package.json"), /may not change/],
    [sh("claude -p hi"), /outside the run's cost caps/],
    [sh("claude plugin eval ."), /outside the run's cost caps/],
    [sh("echo x > ~/alon-skills-outside.txt"), /only in its own clone/],
    [sh('echo x >> "$HOME/alon-skills-outside.txt"'), /only in its own clone/],
    [sh(`echo x | tee ${OUT}`), /only in its own clone/],
    [sh(`cp docs/README.md ${OUT}`), /only in its own clone/],
    [sh(`sed -i s/a/b/ ${OUT}`), /only in its own clone/],
    [sh(`cd ${dirname(OUT)} && echo x > alon-skills-outside.txt`), /only in its own clone/],
    [sh(`git -C ${dirname(OUT)} remote set-url origin x`), /only in its own clone/],
  ]) assert.match(guard(...call) ?? "(allowed)", why, JSON.stringify(call));
});

test("the improve stage does its own work", () => {
  for (const call of [
    write("evals/pony/new/prompt.md"), write("evals/pony/new/graders/a.md"), write("tests/b.test.mjs"), write("tests/fixtures/two/x.txt"),
    edit("scripts/a.mjs"), edit("skills/pony/SKILL.md"), edit("docs/README.md"), edit("evals/rejected-changes.md"),
    sh("git add -A && git commit -m 'test: a new case'"), sh("node --test tests/b.test.mjs 2>/dev/null"), sh("cat tests/a.test.mjs > /dev/null"), sh("echo gh pr merge"),
    ["Write", { file_path: join(tmpdir(), "note.txt"), content: "x" }],
    sh("sed -i 's/$/ end/' docs/README.md"), sh("cp docs/README.md docs/copy.md"), sh("grep -r claude scripts"), sh("git log --oneline"),
  ]) assert.equal(guard(...call), null, JSON.stringify(call));
});

test("other stages keep their own rules", () => {
  for (const call of [edit("tests/a.test.mjs"), sh("git push origin improve/x"), sh("gh pr list")]) assert.equal(guard(...call, "build"), null, JSON.stringify(call));
});

test("a reproduction is frozen once it is committed", () => {
  put("tests/c.test.mjs", "x\n");
  assert.equal(guard(...edit("tests/c.test.mjs")), null);
  git("add", "-A");
  git("commit", "-q", "-m", "test: reproduce");
  assert.match(guard(...edit("tests/c.test.mjs")), /may not change/);
});

const has = (p) => spawnSync("git", ["cat-file", "-e", `main:${p}`], { cwd: repo, env }).status === 0;
const LOG = "evals/rejected-changes.md";
const row = "| 2026-12-24 | pony | a change | 1.00 before, 0.50 after | Reverted |";
const hunk = (...lines) => ["@@ -1,2 +1,3 @@", " # Rejected", ...lines].join("\n");

test("a PR may add cases, tests, fixes and rejection rows", () => {
  assert.deepEqual(checkFiles([
    { filename: "evals/pony/new/prompt.md", status: "added" },
    { filename: "tests/b.test.mjs", status: "added" },
    { filename: "scripts/a.mjs", status: "modified" },
    { filename: LOG, status: "modified", patch: hunk(`+${row}`) },
  ], has), []);
  assert.ok(onlyAddsRows(hunk("-| 2026-11-10 | old | row | x | y |", "\\ No newline at end of file", "+| 2026-11-10 | old | row | x | y |", `+${row}`)), "a last line with no newline");
});

test("a PR may not touch the measure, whatever the status says", () => {
  for (const f of [
    { filename: "evals/pony/old/graders/a.md", status: "modified" },
    { filename: "evals/pony/old/graders/b.md", status: "added" },
    { filename: "tests/a.test.mjs", status: "removed" },
    { filename: "pkg/rows_test.go", status: "modified" },
    { filename: "spec/rows_spec.rb", status: "removed" },
    { filename: "src/RowsTests.cs", status: "modified" },
    { filename: "pyproject.toml", status: "modified" },
    { filename: "web/package.json", status: "added" },
    { filename: "docs/a.md", previous_filename: "tests/a.test.mjs", status: "renamed" },
    { filename: ".github/workflows/improve-limits.yml", status: "modified" },
    { filename: "scripts/improve-limits.mjs", status: "modified" },
    { filename: "skills/improve/SKILL.md", status: "modified" },
    { filename: LOG, status: "removed" },
    { filename: LOG, status: "modified" }, // GitHub leaves the patch out of a large diff
    { filename: LOG, status: "modified", patch: hunk("-| 2026-11-10 | old | row | x | y |", `+${row}`) },
    { filename: LOG, status: "modified", patch: hunk("+Anything goes from here on.") },
  ]) assert.equal(checkFiles([f], has).length, 1, JSON.stringify(f));
});

test("the CI entry fails on a breach and on a list GitHub cut short", () => {
  const file = join(tmp, "files.json");
  const cli = (files, count) => {
    writeFileSync(file, JSON.stringify([files])); // gh --slurp nests the pages
    return spawnSync(process.execPath, [join(root, "scripts", "improve-limits.mjs"), "--files", file, "--count", String(count)], { cwd: repo, encoding: "utf8" });
  };
  const good = { filename: "scripts/a.mjs", status: "modified" };
  assert.equal(cli([good], 1).status, 0);
  assert.equal(cli([good], 2).status, 1);
  assert.equal(cli([good, { filename: "tests/a.test.mjs", status: "modified" }], 2).status, 1);
});

test("the workflow never checks out the PR and always reports its check", () => {
  const yml = readFileSync(join(root, ".github", "workflows", "improve-limits.yml"), "utf8").replace(/\r\n/g, "\n");
  assert.match(yml, /pull_request_target/);
  assert.match(yml, /ref: main\n/);
  assert.doesNotMatch(yml, /head\.sha|refs\/pull|head\.ref\b/);
  assert.match(yml, /\n {2}improve-limits:\n/);
  assert.doesNotMatch(yml, /\bpaths:/, "a path filter would leave a required check pending");
});

test("the ledger summary carries counts and codes, and none of the planted secrets", () => {
  const dir = join(tmp, "runs");
  mkdirSync(dir);
  const SECRET = "sk-planted-1 dana@corp.example /home/dana/private-crm";
  const at = "2026-12-20T10:00:00.000Z";
  for (const [i, reason] of [`refute still failing after 2 fix rounds on 1.1 ${SECRET}`, `refute still failing after 2 fix rounds on 1.2 ${SECRET}`, `something new ${SECRET}`].entries())
    writeFileSync(join(dir, `r${i}.jsonl`), [
      { type: "run", at, id: `r${i} ${SECRET}`, repo: SECRET, branch: SECRET, pid: 1 },
      { type: "stage", at, session: 1, key: "k", stage: SECRET, label: `refute:${SECRET}`, phase: SECRET, outcome: "fail", result: { blocking: [{ issue: SECRET }] }, model: SECRET, toolTrail: [SECRET], usd: 0.5, startedAt: at },
      { type: "session", at, session: 1, sessionId: SECRET, task: `1.${i} ${SECRET}`, startedAt: i ? at : SECRET, usd: 1, outcome: i === 2 ? SECRET : "stopped", reason },
      { type: "run-end", at, outcome: SECRET, reason, usd: 1, durationMs: 1000 },
    ].map((r) => JSON.stringify(r)).join("\n"));
  const r = spawnSync(process.execPath, [join(root, "scripts", "ledger.mjs"), "summary", "--dir", dir], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  for (const s of ["planted", "dana", "corp", "private", "/home", "1.1", "something"]) assert.ok(!r.stdout.includes(s), `${s} in ${r.stdout}`);
  const doc = JSON.parse(r.stdout);
  assert.deepEqual([doc.runs, doc.sessions, doc.usd, doc.durationMs], [3, 3, 3, 3000]);
  assert.deepEqual(doc.stops.map((s) => [s.cause, s.stage, s.outcome, s.rows, s.days]), [["refute-unresolved", "other", "stopped", 2, ["2026-12-20"]], ["other", "other", "other", 1, ["2026-12-20"]]]);
});

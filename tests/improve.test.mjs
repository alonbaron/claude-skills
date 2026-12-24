#!/usr/bin/env node
// scripts/improve.mjs from a repeated failure to a tested fix, against a stand-in `claude` and `gh`, a bare origin and
// a real ledger file. No Claude calls, no network.   node --test tests/improve.test.mjs

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { leak, parse, repeated } from "../scripts/improve.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "alon-skills-improve-test-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const today = new Date().toISOString();

// ---------- the stand-ins ----------
const bin = join(tmp, "bin");
mkdirSync(bin);
const script = (name, body) => {
  writeFileSync(join(bin, name), `#!${process.execPath}\n${body}`);
  chmodSync(join(bin, name), 0o755);
};
// `claude`: runs the scenario's shell script in the clone, then answers with its JSON. `plugin eval` scores a case by
// whether the skill holds the word FIXED.
script("claude", `const fs = require("fs"), cp = require("child_process"), path = require("path");
const a = process.argv.slice(2);
if (a[0] === "--version") { console.log("0.0.0 (stand-in)"); process.exit(0); }
if (a[0] === "plugin") {
  const dir = a[2], evals = path.join(dir, a[a.indexOf("--eval-dir") + 1]), cases = [];
  for (const s of fs.readdirSync(evals)) for (const c of fs.readdirSync(path.join(evals, s))) {
    const skill = fs.readFileSync(path.join(dir, "skills", s, "SKILL.md"), "utf8");
    const passed = c === "old" ? !skill.includes("BREAKS-OLD") : skill.includes("FIXED");
    cases.push({ name: c, arms: { with: [1, 2, 3].map(() => ({ score: passed ? 1 : 0, graders: [{ name: "g", passed }] })) } });
  }
  fs.writeFileSync(a[a.indexOf("--json") + 1], JSON.stringify({ costUsd: 0.5, cases }));
  process.exit(0);
}
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ args: a, stage: process.env.ALON_SKILLS_STAGE, guard: process.env.ALON_SKILLS_GUARD, token: process.env.GH_TOKEN ?? null, remotes: cp.execSync("git remote").toString() }) + "\\n");
cp.execFileSync("bash", ["-ec", process.env.STUB_DO], { stdio: "inherit" });
console.log(JSON.stringify({ total_cost_usd: 0.25, result: process.env.STUB_RESULT }));
`);
script("gh", `const fs = require("fs"), a = process.argv.slice(2), cmd = a.slice(0, 2).join(" ");
if (cmd === "repo view") console.log('{"nameWithOwner":"acme/tools"}');
else if (cmd === "pr list") console.log(process.env.STUB_PRS || "[]");
else if (cmd === "pr create") { fs.appendFileSync(process.env.STUB_LOG + ".pr", JSON.stringify({ args: a, body: fs.readFileSync(a[a.indexOf("--body-file") + 1], "utf8") }) + "\\n"); console.log("https://github.example/acme/tools/pull/1"); }
else console.log("[]");
`);

// ---------- a repo with a bug, and a loop that failed on it in two rows ----------
let n = 0;
function fixture({ rows = ["3.1", "4.2"] } = {}) {
  const dir = join(tmp, `case-${++n}`);
  const [repo, origin, home] = ["tools", "origin.git", "home"].map((d) => join(dir, d));
  mkdirSync(home, { recursive: true });
  const files = {
    "package.json": '{"name":"tools","type":"module","scripts":{"test":"node --test"}}\n',
    "scripts/rows.mjs": 'export const cells = (line) => line.split("|").map((c) => c.trim()).slice(1, -1);\n',
    "tests/rows.test.mjs": 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { cells } from "../scripts/rows.mjs";\ntest("plain", () => assert.deepEqual(cells("| a | b |"), ["a", "b"]));\n',
    "skills/pony/SKILL.md": "---\nname: pony\ndescription: x\n---\n",
    "evals/pony/old/prompt.md": "old\n",
    "evals/rejected-changes.md": "# Rejected\n\n| Date | Skill | Attempted change | Evidence | Outcome |\n|:---|:---|:---|:---|:---|\n",
    ".gitignore": ".claude/scratch/\n",
  };
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), text);
  }
  const git = (...a) => {
    const r = spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Owner");
  git("config", "user.email", "owner@example.invalid");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  git("remote", "add", "origin", origin);
  git("push", "-q", "-u", "origin", "main");
  const runs = join(repo, ".claude", "scratch", "build-loop", "runs");
  mkdirSync(runs, { recursive: true });
  rows.forEach((task, i) => writeFileSync(join(runs, `r${i}.jsonl`), [
    { type: "run", at: today, id: `r${i}` },
    { type: "session", at: today, session: 1, task, startedAt: today, usd: 1, outcome: "stopped", reason: `refute still failing after 2 fix rounds on ${task}: the northern clinic export loses a column` },
    { type: "run-end", at: today, outcome: "done", usd: 1 },
  ].map((r) => JSON.stringify(r)).join("\n")));
  return { dir, repo, origin, home, log: join(dir, "stub.log") };
}
function launch(f, { act = "true", result = {}, prs = "[]", args = [] } = {}) {
  const env = { ...process.env, HOME: f.home, GH_TOKEN: "planted-token", PATH: `${bin}${delimiter}${process.env.PATH}`, STUB_LOG: f.log, STUB_DO: act, STUB_PRS: prs, STUB_RESULT: JSON.stringify({ status: "fixed", problem: "loop:refute-unresolved", skill: "pony", title: "fix(rows): keep an escaped pipe inside its cell", cause: "The splitter treated every pipe as a border.", change: "Split only on a bare pipe.", ...result }) };
  delete env.ALON_SKILLS_GUARD;
  delete env.ALON_SKILLS_STAGE;
  return new Promise((done) => {
    const c = spawn(process.execPath, [join(root, "scripts", "improve.mjs"), "run", "--repo", f.repo, "--max-cost", "1", "--eval-max-cost", "5", ...args], { env });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    c.on("close", (code) => {
      const work = out.match(/working in (\S+)/)?.[1];
      if (work) after(() => rmSync(work, { recursive: true, force: true }));
      const lines = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
      done({ code, out, sessions: lines(f.log), prs: lines(`${f.log}.pr`) });
    });
  });
}
const NEW_TEST = `cat > tests/pipe.test.mjs <<'JS'
import { test } from "node:test";
import assert from "node:assert/strict";
import { cells } from "../scripts/rows.mjs";
test("an escaped pipe", () => assert.deepEqual(cells("| a \\\\| b | c |"), ["a \\\\| b", "c"]));
JS
git add -A; git commit -q -m "test: reproduce the split at an escaped pipe"`;
const FIX = `sed -i 's/split("|")/split(\\/(?<!\\\\\\\\)[|]\\/)/' scripts/rows.mjs; git commit -q -am "fix: keep an escaped pipe inside its cell"`;
const CASE = 'mkdir -p evals/pony/new; echo new > evals/pony/new/prompt.md; git add -A; git commit -q -m "test: a new case"';
const originHas = (f, ref = "improve/*") => spawnSync("git", ["-C", f.origin, "for-each-ref", "--format=%(refname:short)", `refs/heads/${ref}`], { encoding: "utf8" }).stdout.trim();

const all = { concurrency: 4, timeout: 60000 };
test("the launcher", all, async (t) => {
  await Promise.all([
    t.test("a failure in two rows ends in a PR with a test that failed before and passes after", async () => {
      const f = fixture();
      const r = await launch(f, { act: `${NEW_TEST}; ${FIX}` });
      assert.equal(r.code, 0, r.out);
      const [s] = r.sessions;
      assert.deepEqual([s.stage, s.guard, s.token, s.remotes], ["improve", "1", null, ""], "guarded, with no login and no remote");
      assert.equal(s.args[s.args.indexOf("--max-budget-usd") + 1], "1");
      assert.equal(r.prs.length, 1, r.out);
      const { args, body } = r.prs[0];
      assert.deepEqual([args[args.indexOf("--base") + 1], args.includes("merge")], ["main", false]);
      assert.match(body, /^Problem: `loop:refute-unresolved`$/m);
      assert.match(body, /Seen 2 times/);
      assert.match(body, /pipe\.test\.mjs \| 0 of 3 pass \| 3 of 3 pass \|/);
      assert.match(body, /rows\.test\.mjs/, "the affected existing test ran too");
      assert.ok(!body.includes("clinic"), "no ledger text in the PR");
      const log = spawnSync("git", ["-C", f.origin, "log", "--format=%an|%s", `main..${originHas(f)}`], { encoding: "utf8" }).stdout.trim().split("\n");
      assert.deepEqual(log, ["Owner|fix: keep an escaped pipe inside its cell", "Owner|test: reproduce the split at an escaped pipe"]);
    }),
    t.test("nothing repeated: no session starts", async () => {
      const f = fixture({ rows: ["3.1", "3.1"] });
      const r = await launch(f);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /no repeated problem: 1 seen once/);
      assert.deepEqual([r.sessions, r.prs], [[], []]);
    }),
    t.test("a problem with an open improve PR is not taken again", async () => {
      const r = await launch(fixture(), { prs: JSON.stringify([{ headRefName: "improve/1", state: "OPEN", closedAt: null, body: "Problem: `loop:refute-unresolved`" }]) });
      assert.match(r.out, /no repeated problem/);
      assert.equal(r.sessions.length, 0);
    }),
    ...[
      ["an existing test edited", `${NEW_TEST}; echo "// skip" > tests/rows.test.mjs; git commit -q -am "fix: x"`, /tests\/rows\.test\.mjs is an existing eval, grader or test/],
      ["a grader added to an existing case", `mkdir -p evals/pony/old/graders; echo x > evals/pony/old/graders/easy.md; git add -A; git commit -q -m "test: x"; ${FIX}`, /would change the existing case/],
      ["the reproduction edited after it was committed", `${NEW_TEST}; echo > tests/pipe.test.mjs; git commit -q -am "fix: x"`, /frozen once it is committed/],
      ["one commit for both", `${NEW_TEST}; ${FIX}; git reset -q --soft HEAD~2; git commit -q -m "fix: x"`, /a fix is two commits/],
      ["a co-author trailer", `${NEW_TEST}; ${FIX}; git commit -q --amend -m "fix: x" -m "Co-Authored-By: Someone <s@example.invalid>"`, /attribution line/],
    ].map(([name, act, why]) => t.test(`refused, nothing published: ${name}`, async () => {
      const f = fixture();
      const r = await launch(f, { act });
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, why);
      assert.deepEqual([r.prs, originHas(f)], [[], ""]);
    })),
    t.test("text copied from the ledger is not published", async () => {
      const f = fixture();
      const r = await launch(f, { act: `${NEW_TEST}; ${FIX}`, result: { cause: "It says the northern clinic export loses a column." } });
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /not published: .*copied from a ledger/);
      assert.equal(originHas(f), "");
    }),
    t.test("a fix that does not hold becomes one row in the rejection log", async () => {
      const f = fixture();
      const r = await launch(f, { act: `${NEW_TEST}; echo "// no change" >> scripts/rows.mjs; git commit -q -am "fix: x"` });
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /rejected: the new test still fails/);
      const diff = spawnSync("git", ["-C", f.origin, "diff", "main", originHas(f)], { encoding: "utf8" }).stdout;
      assert.match(diff, /^\+\| \d{4}-\d\d-\d\d \| pony \| Split only on a bare pipe\. \| the new test still fails with the change\..*0 of 3 pass before, 0 of 3 pass after/m);
      assert.deepEqual(diff.match(/^diff .*/gm), ["diff --git a/evals/rejected-changes.md b/evals/rejected-changes.md"]);
    }),
    t.test("a skill change is scored on both commits, with the skill's other cases", async () => {
      const r = await launch(fixture(), { act: `${CASE}; echo FIXED >> skills/pony/SKILL.md; git commit -q -am "fix: x"` });
      assert.match(r.prs[0]?.body ?? r.out, /eval pony\/new \| 0\.00 \| 1\.00 \|\n\| eval pony\/old \| 1\.00 \| 1\.00/);
      assert.match(r.prs[0].body, /\$1\.00 for evals/);
    }),
    t.test("a skill change that breaks another case is rejected", async () => {
      const r = await launch(fixture(), { act: `${CASE}; echo FIXED BREAKS-OLD >> skills/pony/SKILL.md; git commit -q -am "fix: x"` });
      assert.match(r.out, /rejected: a grader drops in pony\/old and stays down/);
      assert.match(r.prs[0].body, /^Rejected: /m);
    }),
    t.test("a flaky test or a workflow is reported, not changed", async () => {
      const f = fixture();
      const r = await launch(f, { result: { status: "report", change: "--- a/tests/rows.test.mjs" } });
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /Nothing was published\.\n--- a\/tests\/rows\.test\.mjs/);
      assert.deepEqual([r.prs, originHas(f)], [[], ""]);
    }),
  ]);
});

test("both caps are required", () => {
  assert.match(parse(["run", "--max-cost", "5"]).error, /both caps/);
  assert.match(parse(["run", "--max-cost", "0", "--eval-max-cost", "5"]).error, /above 0/);
  assert.equal(parse(["run", "--max-cost", "5", "--eval-max-cost", "5"]).error, undefined);
});

test("two tasks make a repeat; retries, second sources, routine stops and settled days do not", () => {
  const s = (problem, key, at = "2026-12-20", source = "ledger") => ({ problem, key, at, source, quote: "q" });
  const codes = (list, settled) => repeated(list, settled).candidates.map((c) => c.problem);
  assert.deepEqual(codes([s("loop:tests-failed", "a"), s("loop:tests-failed", "b")]), ["loop:tests-failed"]);
  assert.deepEqual(codes([s("loop:tests-failed", "a"), s("loop:tests-failed", "a", "2026-12-21"), s("loop:tests-failed", "a", "2026-12-21", "handoff")]), []);
  assert.deepEqual(codes(["cap", "usage-limit", "no-eligible-row", "other"].flatMap((c) => [s(`loop:${c}`, "a"), s(`loop:${c}`, "b")])), []);
  const old = [s("ci:tests", "a"), s("ci:tests", "b", "2026-12-22")];
  assert.deepEqual(codes(old, new Map([["ci:tests", "2026-12-21"]])), []);
  assert.deepEqual(codes(old, new Map([["ci:tests", "2026-12-19"]])), ["ci:tests"]);
});

test("the publish check catches an address, a repo name and copied words, and lets known text through", () => {
  const secrets = { texts: ["Refute still failing, after two fix rounds on it"], names: ["private-crm"] };
  assert.match(leak("write to dana@corp.com", secrets), /address/);
  assert.match(leak("seen in Private-CRM", secrets), /another repo/);
  assert.match(leak("refute still failing after two fix rounds", secrets), /copied/);
  assert.equal(leak("refute still failing after two fix rounds", secrets, "// refute still failing after two fix rounds on it"), null);
  assert.equal(leak("refute failed twice; test@example.invalid", secrets), null);
});

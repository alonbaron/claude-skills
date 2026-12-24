#!/usr/bin/env node
// The build loop's verify stage end to end: scripts/autobuild.mjs builds the one row of a real temp git repo through
// the real workflows/build-loop.js, and the checks read what is left behind (TODO row, commits, state file, report,
// ledger). `claude` is tests/fixtures/claude-loop-stub.mjs, so there are no model calls, no network and no cost.
//   node --test tests/build-loop-verify-e2e.test.mjs
// Nothing here can hang: the driver stops a session at --max-minutes, each process has a time limit above that, and
// each test has its own above both. A normal run takes seconds.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SESSION_MINUTES = "0.4"; // 24 s
const DRIVE_MS = 35000;
const ONE_DRIVE = { timeout: 45000 };
const TWO_DRIVES = { timeout: 80000 };

const VERIFY_SKILL = ".claude/skills/verify/SKILL.md";
const STATE = ".build-loop/1.1.json";
const BRANCH = "feat/greeting";
const FAILURE = "node src/greet.mjs Ada: expected Hello, Ada! saw Howdy, Ada!";

const tmp = mkdtempSync(join(tmpdir(), "alon-skills-verify-e2e-"));
process.on("exit", () => {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
});
const home = join(tmp, "home");
const bin = join(tmp, "bin");
mkdirSync(home);
mkdirSync(bin);
const stub = join(root, "tests", "fixtures", "claude-loop-stub.mjs");
if (process.platform === "win32") writeFileSync(join(bin, "claude.cmd"), `@echo off\r\n"${process.execPath}" "${stub}" %*\r\n`);
else {
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${stub}" "$@"\n`);
  chmodSync(join(bin, "claude"), 0o755);
}
// The machine's own git config, git hook variables and usage gate stay out of the fixture.
const gitConfig = join(tmp, "gitconfig");
writeFileSync(gitConfig, "[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n");
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|AUTOBUILD_|STUB_)/.test(k)));
Object.assign(env, { PATH: `${bin}${delimiter}${process.env.PATH}`, HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1" });

function newRepo(name, hasVerifySkill) {
  const dir = join(tmp, name);
  const put = (file, text) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  put("TODO_WORKFLOW.md", `| # | Task | Architecture Ref | Status | Branch |\n|---|---|---|---|---|\n| 1.1 | Change the greeting text to Hello | SOURCE_OF_TRUTH.md | [ ] | ${BRANCH} |\n`);
  put("SOURCE_OF_TRUTH.md", "# Source of truth\n\nThe greeting is Hello.\n");
  put("src/greet.mjs", "console.log(`Hi, ${process.argv[2]}!`);\n");
  put(".gitignore", ".claude/scratch/\n");
  if (hasVerifySkill) put(VERIFY_SKILL, "---\nname: verify\ndescription: Checks the greeting\n---\n\nRun: node src/greet.mjs Ada\nExpect: Hello, Ada!\n");
  const git = (...args) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8", timeout: 10000 }).trim();
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "chore: fixture");
  return { dir, git };
}

/** One driver run on row 1.1: the workflow's own report, the driver's output, and the stage rows of its ledger. */
async function drive({ dir }, stubEnv = {}) {
  const scratch = join(dir, ".claude", "scratch", "build-loop");
  const args = [join(root, "scripts", "autobuild.mjs"), "--repo", dir, "--task", "1.1", "--max-minutes", SESSION_MINUTES];
  const log = () => readFileSync(join(scratch, "autobuild.log"), "utf8");
  const { stdout } = await promisify(execFile)(process.execPath, args, { env: { ...env, ...stubEnv, STUB_REPO: dir }, encoding: "utf8", timeout: DRIVE_MS, killSignal: "SIGKILL" }).catch((e) => {
    throw new Error(`the driver exited ${e.code ?? e.signal}; its log ends:\n${log().slice(-3000)}`);
  });
  const report = JSON.parse(log().split("\n").filter((l) => l.startsWith('{"tasks":')).at(-1));
  const ledger = readdirSync(join(scratch, "runs")).sort().at(-1);
  const rows = readFileSync(join(scratch, "runs", ledger), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const stages = rows.filter((r) => r.type === "stage");
  return { report, row: report.tasks[0], stdout, stages, names: stages.map((s) => s.stage) };
}
const statusCell = ({ dir }) => readFileSync(join(dir, "TODO_WORKFLOW.md"), "utf8").split("\n").find((l) => l.startsWith("| 1.1 |")).split("|")[4].trim();
const trailers = ({ git }) => git("log", "--reverse", "--format=%(trailers:key=Build-Loop-Stage,valueonly,separator=%x2C)", "main..HEAD").split("\n").filter(Boolean);

function assertFinished(repo, row) {
  assert.equal(row.status, "[FINISHED - PENDING MERGE]");
  assert.equal(row.closed, true);
  assert.match(statusCell(repo), /^\[FINISHED - PENDING MERGE\] head \w+$/);
  assert.equal(repo.git("branch", "--show-current"), BRANCH);
  assert.equal(existsSync(join(repo.dir, STATE)), false, "the close removed the resume state");
  assert.equal(repo.git("status", "--short"), "");
}

test("with a verify skill that passes, the row closes as finished and the pass is recorded", ONE_DRIVE, async () => {
  const repo = newRepo("pass", true);
  const { row, stdout, stages, names } = await drive(repo);
  assert.deepEqual(names, ["plan", "build", "measure", "verify", "close", "review"]);
  assertFinished(repo, row);
  assert.equal(row.verify, "passed (1 check)");
  const verify = stages.find((s) => s.stage === "verify");
  assert.deepEqual([verify.outcome, verify.result.verdict], ["ok", "pass"]);
  assert.match(stdout, /< Verify: verify:1\.1 -> PASS ran=1 failures=0/);
  assert.deepEqual(trailers(repo), ["1.1 plan", "1.1 build", "1.1 build", "1.1 measure", "1.1 verify", "1.1 close"]);
});

test("with a verify skill that fails, the row closes BLOCKED with its state, and a resumed run that passes closes it", TWO_DRIVES, async () => {
  const repo = newRepo("fail", true);
  const broken = { STUB_BROKEN: "1" };
  const first = await drive(repo, broken);
  assert.deepEqual(first.names, ["plan", "build", "measure", "verify", "close"], "a blocked row joins no batch review");
  assert.deepEqual([first.row.status, first.row.reason], ["[BLOCKED]", `verify failed: ${FAILURE}`]);
  assert.equal(first.row.verify, `failed: ${FAILURE}`);
  assert.equal(first.report.stoppedBecause, `verify failed: ${FAILURE} on 1.1`);
  assert.equal(first.stages.find((s) => s.stage === "verify").outcome, "fail");
  assert.ok(statusCell(repo).startsWith(`[BLOCKED] verify failed: ${FAILURE}`), statusCell(repo));
  assert.doesNotMatch(repo.git("log", "-p", "--all", "--", "TODO_WORKFLOW.md"), /FINISHED/, "no commit ever called the row finished");
  assert.equal(repo.git("status", "--short"), "");
  const state = JSON.parse(repo.git("show", `HEAD:${STATE}`));
  assert.deepEqual(state.artifacts.verifyFailures, [FAILURE]);
  assert.deepEqual(state.completedStages, ["plan", "build", "measure", "verify"]);

  // The stub's build is still broken unless the prompt hands it the recorded failure, so a pass proves the state was used.
  const second = await drive(repo, broken);
  assert.deepEqual(second.names, ["plan", "build", "measure", "verify", "close", "review"]);
  assert.equal(second.stages[0].result.resuming, true);
  assertFinished(repo, second.row);
  assert.equal(second.row.verify, "passed (1 check)");
});

test("with no verify skill, the stage is skipped, the row closes as before and the report says why", ONE_DRIVE, async () => {
  const repo = newRepo("none", false);
  // The build is broken here too: with nothing to check it, the row still closes on the other stages.
  const { row, stdout, names } = await drive(repo, { STUB_BROKEN: "1" });
  assert.deepEqual(names, ["plan", "build", "measure", "close", "review"]);
  assertFinished(repo, row);
  assert.equal(row.verify, `not run: the repo has no ${VERIFY_SKILL}`);
  assert.doesNotMatch(stdout, /Verify: /);
  assert.ok(!trailers(repo).includes("1.1 verify"));
});

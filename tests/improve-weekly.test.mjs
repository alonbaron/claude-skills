#!/usr/bin/env node
// scripts/improve-weekly.mjs against a stand-in launcher, `gh` and usage reader, in a home folder of its own. Linux
// only (flock, ps, /proc). No Claude calls, no network.   node --test tests/improve-weekly.test.mjs

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LIMITS, gate, hasWork, resultOf, supervise } from "../scripts/improve-weekly.mjs";

const script = resolve(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "improve-weekly.mjs");
const tmp = mkdtempSync(join(tmpdir(), "alon-skills-weekly-test-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const DAY = 86400000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const LOW = "5-hour window: 12% used, resets 18:10\nweekly: 3% used, resets Fri";
const until = async (check, what) => {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`timed out: ${what}`);
};
const isAlive = (pid) => {
  try {
    return process.kill(pid, 0) && !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch {
    return false;
  }
};

let n = 0;
function machine({ launcher = 'console.log("no repeated problem: 0 seen once, none twice. No session started.")', usage = LOW, state } = {}) {
  const dir = join(tmp, `m${++n}`);
  const [home, plugin, repo, bin] = ["home", "plugin", "repo", "bin"].map((d) => join(dir, d));
  const own = join(home, ".claude", "improve");
  for (const d of [own, join(plugin, "scripts"), join(repo, ".claude/scratch/build-loop/runs"), bin]) mkdirSync(d, { recursive: true });
  const calls = join(dir, "launcher.jsonl");
  const sent = join(dir, "sent");
  writeFileSync(join(plugin, "scripts/improve.mjs"), `import { appendFileSync } from "node:fs";\nimport { spawn } from "node:child_process";
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args: process.argv.slice(2), env: Object.keys(process.env) }) + "\\n");\n${launcher}\n`);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\n[ -e "${dir}/offline" ] && { echo "HTTP 404" >&2; exit 1; }\necho "$*" >> "${sent}"\n`);
  chmodSync(join(bin, "gh"), 0o755);
  writeFileSync(join(dir, "usage"), usage);
  writeFileSync(join(own, "config.json"), JSON.stringify({ plugin, repo, from: [repo], ledgers: [repo], usageCmd: `cat ${dir}/usage` }));
  if (state) writeFileSync(join(own, "state.json"), JSON.stringify(state));
  const env = { ...process.env, HOME: home, PATH: `${bin}${delimiter}${process.env.PATH}`, ALON_SKILLS_GUARD: "1", ANTHROPIC_API_KEY: "x", CLAUDE_CODE_USE_BEDROCK: "1" };
  const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n") : []);
  return {
    dir, repo, home, own, env,
    run: (...a) => spawnSync(process.execPath, [script, ...a], { env, encoding: "utf8" }),
    state: () => JSON.parse(readFileSync(join(own, "state.json"), "utf8")),
    calls: () => lines(calls).map((l) => JSON.parse(l)),
    sent: () => lines(sent).map((l) => l.match(/code=(\S+)/)[1]),
  };
}

test("a run gets both caps, records the attempt and sends only a code", () => {
  const m = machine();
  const r = m.run("run");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const [call, ...more] = m.calls();
  assert.equal(more.length, 0);
  assert.deepEqual(call.args, ["run", "--repo", m.repo, "--from", m.repo, "--max-cost", "5", "--eval-max-cost", "20"]);
  assert.equal(LIMITS.ms, 4 * 60 * 60 * 1000);
  for (const k of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_USE_BEDROCK", "ALON_SKILLS_GUARD"]) assert.ok(!call.env.includes(k), k);
  assert.equal(m.state().lastResult.code, "none");
  assert.equal(m.state().running, undefined);
  assert.equal(readFileSync(join(m.dir, "sent"), "utf8"), "workflow run improve-heartbeat.yml --ref main -f code=none\n");
  assert.match(m.run("status").stdout, /next run: +the first Claude session after/);
});

test("the usage gate refuses at the limits, and when a figure is missing", () => {
  const read = (five, week) => gate(`5-hour window: ${five}% used, resets\nweekly: ${week}% used, resets`);
  assert.equal(read(49, 69), null);
  assert.match(read(50, 0), /5-hour/);
  assert.match(read(0, 70), /week/);
  for (const text of ["", "5-hour window: 1% used", "weekly: 1% used", "5-hour window: ?% used\nweekly: 1% used"]) assert.match(gate(text), /could not be read/);
});

test("a refused start is no attempt, so the next session tries again", () => {
  const m = machine({ usage: "" });
  assert.match(m.run("run").stdout, /not started: usage could not be read/);
  assert.equal(m.calls().length, 0);
  assert.ok(!existsSync(join(m.own, "state.json")));
});

test("the pause file blocks a run, and counts as a sign of life once a week", () => {
  const m = machine();
  writeFileSync(join(m.home, ".claude/improve.paused"), "");
  m.run("run");
  m.run("run");
  assert.equal(m.calls().length, 0);
  assert.deepEqual(m.sent(), ["paused"]);
  assert.match(m.run("status").stdout, /next run: +paused/);
});

test("the hook is silent and starts one run, only when one is due", async () => {
  const m = machine({ state: { lastAttempt: ago(8), lastReport: ago(8) } });
  const hooks = [m.run("hook"), m.run("hook"), m.run("hook")];
  for (const h of hooks) assert.deepEqual([h.status, h.stdout, h.stderr], [0, "", ""]);
  await until(() => m.state().lastResult && m.state().lastReport > ago(1), "the background run");
  m.run("hook");
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(m.calls().length, 1);
  assert.equal(hasWork({ lastAttempt: ago(6.9) }, false), false);
  assert.equal(hasWork({ lastAttempt: ago(7) }, false), true);
});

test("a failed run is reported and not tried again that week", async () => {
  const m = machine({ launcher: "process.exit(1)" });
  assert.equal(m.run("run").status, 1);
  assert.deepEqual(m.sent(), ["failed"]);
  m.run("hook");
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(m.calls().length, 1);
});

test("a run that died is recorded as interrupted, not started again", () => {
  const m = machine({ state: { lastAttempt: ago(1), running: { pid: 999999999, at: ago(1), log: "x" } } });
  m.run("locked", "if-due");
  assert.equal(m.state().lastResult.code, "interrupted");
  assert.deepEqual([m.sent(), m.calls().length], [["interrupted"], 0]);
});

test("a broken state file starts nothing", () => {
  const m = machine();
  writeFileSync(join(m.own, "state.json"), "{");
  assert.equal(m.run("run").status, 1);
  assert.equal(m.calls().length, 0);
});

test("a result GitHub did not take is sent later", () => {
  const m = machine();
  writeFileSync(join(m.dir, "offline"), "");
  m.run("run");
  assert.equal(m.state().unsent, "none");
  rmSync(join(m.dir, "offline"));
  m.run("locked", "if-due");
  assert.deepEqual([m.sent(), m.state().unsent, m.calls().length], [["none"], undefined, 1]);
});

test("a failure GitHub has not seen survives a pause", () => {
  const m = machine({ launcher: "process.exit(1)" });
  writeFileSync(join(m.dir, "offline"), "");
  m.run("run");
  writeFileSync(join(m.home, ".claude/improve.paused"), "");
  m.run("run");
  assert.equal(m.state().unsent, "failed");
  rmSync(join(m.dir, "offline"));
  m.run("run");
  assert.deepEqual([m.sent()[0], m.state().unsent], ["failed", undefined]);
});

test("a pause set while the usage is being read still holds", () => {
  const m = machine();
  const file = join(m.own, "config.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...config, usageCmd: `${config.usageCmd}; touch ${m.home}/.claude/improve.paused` }));
  m.run("run");
  assert.equal(m.calls().length, 0);
});

test("the improver does not take up its own alarm", () => {
  const m = machine();
  const runs = ["improve-heartbeat", "nightly"].flatMap((workflowName) => [1, 2].map((i) => ({ workflowName, headSha: `${i}`.repeat(40), createdAt: ago(i) })));
  writeFileSync(join(m.dir, "bin/gh"), `#!/bin/sh\ncase "$1 $2" in "repo view") echo '{"nameWithOwner":"acme/tools"}';; "run list") echo '${JSON.stringify(runs)}';; *) echo "[]";; esac\n`);
  const r = spawnSync(process.execPath, [join(dirname(script), "improve.mjs"), "collect", "--repo", m.repo, "--no-transcripts"], { env: m.env, encoding: "utf8" });
  assert.deepEqual(JSON.parse(r.stdout).candidates.map((c) => c.problem), ["ci:nightly"]);
});

test("a missing ledger folder is a failure, though the launcher would call it nothing to do", () => {
  const m = machine();
  rmSync(join(m.repo, ".claude/scratch/build-loop"), { recursive: true });
  assert.equal(m.run("run").status, 1);
  assert.deepEqual([m.sent(), m.calls().length], [["no-ledger"], 0]);
});

test("the launcher's last words become a code", () => {
  assert.equal(resultOf(0, "session: fixed, $1\nfixed: https://github.example/a/b/pull/1\n"), "pr");
  assert.equal(resultOf(0, "rejected: the new test passes\nrejected: https://github.example/a/b/pull/1\n"), "pr");
  assert.equal(resultOf(0, "nothing to fix: unrelated causes\n"), "none");
  assert.equal(resultOf(0, "loop:x needs a change a run may not make. Nothing was published.\nfixed: https://a.example/1\n"), "report");
  assert.equal(resultOf(0, "ci:Build and test needs a change a run may not make. Nothing was published.\n"), "report");
  assert.equal(resultOf(0, "something new\n"), "failed");
  assert.equal(resultOf(1, "nothing to fix: x\n"), "failed");
});

// A child in a process group of its own, as the launcher's tests and evals have.
const STUBBORN = `const c = spawn("sh", ["-c", "trap '' TERM; while :; do sleep 0.2; done"], { detached: true, stdio: "ignore" });
console.log("child " + c.pid);
setInterval(() => {}, 1000);`;

test("the time limit ends the run and everything it started", async () => {
  const log = join(tmp, "timeout.log");
  const r = await supervise(process.execPath, ["--input-type=module", "-e", `import { spawn } from "node:child_process";\n${STUBBORN}`], { log, ms: 1500, graceMs: 1000 });
  assert.equal(r.ended, "timeout");
  const pid = Number(readFileSync(log, "utf8").match(/child (\d+)/)[1]);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!isAlive(pid), "the wrapper exits as soon as this resolves, so the child must be gone by now");
});

test("a signal from the machine ends the run and counts as interrupted", async () => {
  const m = machine({ launcher: "setInterval(() => {}, 1000);" });
  const going = spawn(process.execPath, [script, "run"], { env: m.env, stdio: "ignore" });
  const exited = new Promise((r) => going.on("exit", r));
  await until(() => m.calls().length, "the run to start");
  assert.match(m.run("locked").stdout, /another run is in progress/); // as if its flock had been killed
  process.kill(m.state().running.pid, "SIGTERM");
  assert.equal(await exited, 1);
  assert.deepEqual([m.state().lastResult.code, m.sent()], ["interrupted", ["interrupted"]]);
});

test("stop ends the run in progress, and a second run can't start beside it", async () => {
  const m = machine({ launcher: STUBBORN.replace("trap '' TERM; ", "") });
  const going = spawn(process.execPath, [script, "run"], { env: m.env, stdio: "ignore" });
  const exited = new Promise((r) => going.on("exit", r));
  const log = () => (existsSync(join(m.own, "state.json")) && m.state().running ? readFileSync(m.state().running.log, "utf8") : "");
  await until(() => /child \d+/.test(log()), "the run to start");
  const pid = Number(log().match(/child (\d+)/)[1]);
  assert.match(m.run("run").stdout, /another run is in progress/);
  assert.equal(m.run("stop").status, 0);
  assert.equal(await exited, 0);
  await until(() => !isAlive(pid), "the child to die");
  assert.equal(m.state().lastResult.code, "stopped");
  assert.equal(m.calls().length, 1);
  assert.match(m.run("stop").stdout, /no run in progress/);
});

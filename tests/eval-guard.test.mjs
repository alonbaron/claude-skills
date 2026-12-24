// The eval guard's timeout, cost cap and argument passing, against a stand-in command. No Claude calls, no network.
//   node --test tests/eval-guard.test.mjs

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const guard = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".github", "scripts", "eval-guard.mjs");
const isWindows = process.platform === "win32";
const tmp = mkdtempSync(join(tmpdir(), "alon-skills-eval-guard-"));
after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));

const file = (name, text) => {
  writeFileSync(join(tmp, name), text);
  return join(tmp, name);
};
const echo = file("echo.mjs", "console.log(JSON.stringify(process.argv.slice(2)));");
const exit = file("exit.mjs", "process.exit(Number(process.argv[2]));");
const slow = file("slow.mjs", 'console.log("up"); setTimeout(() => process.exit(3), 700);');
// Hangs with two children, one of them in a process group of its own. All three ignore SIGTERM.
const hang = file(
  "hang.mjs",
  `import { spawn } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
const [out, role] = process.argv.slice(2);
if (role !== "child") {
  const start = (detached) => spawn(process.execPath, [process.argv[1], out, "child"], { stdio: "ignore", detached }).pid;
  writeFileSync(out + ".tmp", JSON.stringify([process.pid, start(false), start(true)]));
  renameSync(out + ".tmp", out);
}`,
);

const baseEnv = { ...process.env };
for (const name of ["EVAL_TIMEOUT_MINUTES", "EVAL_MAX_COST_USD", "EVAL_RUNS", "GITHUB_ACTIONS"]) delete baseEnv[name];
function start(args, env = {}) {
  const child = spawn(process.execPath, [guard, ...args], { env: { ...baseEnv, ...env } });
  const result = { child, stdout: "", stderr: "" };
  child.stdout.on("data", (d) => (result.stdout += d));
  child.stderr.on("data", (d) => (result.stderr += d));
  result.done = new Promise((ok) => child.on("close", (code) => ok({ code, stdout: result.stdout, stderr: result.stderr })));
  return result;
}
const run = (args, env) => start(args, env).done;
const echoed = async (own, forwarded, env) => {
  const r = await run([...own, "--", process.execPath, echo, ...forwarded], env);
  assert.equal(r.code, 0, r.stderr);
  return { args: JSON.parse(r.stdout), stderr: r.stderr };
};
function isAlive(pid) {
  if (isWindows) {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  }
  // A killed process nobody has reaped yet (state Z) is dead.
  const { stdout } = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  return stdout.trim() !== "" && !stdout.trim().startsWith("Z");
}
async function assertAllDead(pids) {
  for (let i = 0; i < 20 && pids.some(isAlive); i++) await sleep(100);
  const left = pids.filter(isAlive);
  for (const pid of left) process.kill(pid, "SIGKILL");
  assert.deepEqual(left, [], "processes left running");
}

const limit = { timeout: 30_000 };
describe("eval-guard", { concurrency: 4 }, () => {
  test("a hung command is stopped with its children, and the timeout is reported", limit, async () => {
    const pids = join(tmp, "timeout-pids.json");
    const log = join(tmp, "guard.log");
    const own = ["--timeout-minutes", "0.08", "--grace-seconds", "1", "--log", log];
    const r = await run([...own, "--", process.execPath, hang, pids], { GITHUB_ACTIONS: "true" });
    assert.equal(r.code, 124, r.stderr);
    assert.match(r.stderr, /TIMEOUT: the command was still running after 0\.08 min/);
    assert.match(r.stdout, /^::error title=Eval timed out::/m);
    assert.match(readFileSync(log, "utf8"), /caps: timeout 0\.08 min.*\n.*TIMEOUT/);
    const started = JSON.parse(readFileSync(pids, "utf8"));
    assert.equal(started.length, 3);
    await assertAllDead(started);
  });

  // Windows has no SIGTERM to catch: ending the guard there ends it at once.
  test("a cancelled guard stops the command and its children", { ...limit, skip: isWindows }, async () => {
    const pids = join(tmp, "cancel-pids.json");
    const g = start(["--grace-seconds", "1", "--", process.execPath, hang, pids]);
    while (!existsSync(pids)) await sleep(50);
    g.child.kill("SIGTERM");
    const r = await g.done;
    assert.equal(r.code, 143, r.stderr);
    await assertAllDead(JSON.parse(readFileSync(pids, "utf8")));
  });

  test("a detached run survives its terminal closing", { ...limit, skip: isWindows }, async () => {
    const g = start(["--", process.execPath, slow]);
    while (!g.stdout.includes("up")) await sleep(20);
    g.child.kill("SIGHUP");
    assert.equal((await g.done).code, 3);
  });

  test("a guard whose output is gone still stops the command", { ...limit, skip: isWindows }, async () => {
    const pids = join(tmp, "pipe-pids.json");
    const g = start(["--timeout-minutes", "0.03", "--grace-seconds", "1", "--", process.execPath, hang, pids]);
    while (!existsSync(pids)) await sleep(20);
    g.child.stdout.destroy();
    g.child.stderr.destroy();
    assert.equal((await g.done).code, 124);
    await assertAllDead(JSON.parse(readFileSync(pids, "utf8")));
  });

  test("a fast command's exit code comes back", limit, async () => {
    for (const code of [0, 1, 2, 7]) {
      const r = await run(["--", process.execPath, exit, String(code)]);
      assert.equal(r.code, code);
      assert.doesNotMatch(r.stderr, /TIMEOUT/);
    }
  });

  test("a command that cannot start exits 127", limit, async () => {
    const r = await run(["--", join(tmp, "no-such-command")]);
    assert.equal(r.code, 127);
    assert.match(r.stderr, /cannot start/);
  });

  test("arguments after -- are forwarded unchanged", limit, async () => {
    const forwarded = [".", "--allow-tools", "Write", "Edit", "--case", "a b*", "", 'q"uote', "$HOME", "--timeout-minutes", "x", "--", "--log"];
    const bare = await echoed(["--max-cost-usd", "none", "--runs", "none"], forwarded);
    assert.deepEqual(bare.args, forwarded);
    const capped = await echoed([], forwarded);
    assert.deepEqual(capped.args, [...forwarded, "--max-cost-usd", "30", "--runs", "2"]);
  });

  test("the caps: default, variable, flag, none, and the command's own", limit, async () => {
    const [byDefault, blank, byEnv, byFlag, none, own] = await Promise.all([
      echoed([], []),
      echoed([], [], { EVAL_MAX_COST_USD: "", EVAL_TIMEOUT_MINUTES: "" }),
      echoed([], [], { EVAL_MAX_COST_USD: "12.5", EVAL_TIMEOUT_MINUTES: "7" }),
      echoed(["--max-cost-usd=5", "--runs", "1"], [], { EVAL_MAX_COST_USD: "12.5" }),
      echoed(["--max-cost-usd", "none"], [], { EVAL_RUNS: "none" }),
      echoed([], ["--max-cost-usd=3", "--runs", "4"]),
    ]);
    assert.deepEqual(byDefault.args, ["--max-cost-usd", "30", "--runs", "2"]);
    assert.match(byDefault.stderr, /caps: timeout 60 min, --max-cost-usd 30, --runs 2/);
    assert.deepEqual(blank.args, byDefault.args);
    assert.deepEqual(byEnv.args, ["--max-cost-usd", "12.5", "--runs", "2"]);
    assert.match(byEnv.stderr, /timeout 7 min/);
    assert.deepEqual(byFlag.args, ["--max-cost-usd", "5", "--runs", "1"]);
    assert.deepEqual(none.args, []);
    assert.match(none.stderr, /--max-cost-usd not set by the guard/);
    assert.deepEqual(own.args, ["--max-cost-usd=3", "--runs", "4"]);
    assert.match(own.stderr, /--max-cost-usd from the command/);
  });

  test("bad flags are refused before the command starts", limit, async () => {
    const cases = [
      ...["0", "-1", "abc", "", "1441", "none", "1e3"].map((v) => [["--timeout-minutes", v]]),
      ...["0", "-5", "$5", "NaN", ""].map((v) => [["--max-cost-usd", v]]),
      ...["0", "1.5", "two"].map((v) => [["--runs", v]]),
      [["--grace-seconds", "61"]],
      [["--timeout-minutes"]],
      [["--tiemout", "5"]],
      [[], { EVAL_MAX_COST_USD: "lots" }],
      [["--max-cost-usd", "5"], {}, ["--max-cost-usd", "9"]],
    ];
    const results = await Promise.all(cases.map(([own, env, extra = []]) => run([...own, "--", process.execPath, echo, ...extra], env)));
    results.forEach((r, i) => {
      assert.equal(r.code, 64, `${JSON.stringify(cases[i])}: ${r.stderr}`);
      assert.equal(r.stdout, "", "the command must not start");
    });
    assert.equal((await run(["--timeout-minutes", "5"])).code, 64, "no command");
  });
});

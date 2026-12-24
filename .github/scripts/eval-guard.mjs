#!/usr/bin/env node
// Runs an eval command under a wall-clock timeout and a cost ceiling, so a hung or oversized eval can neither
// hang nor use up a five-hour plan window.
//
//   node .github/scripts/eval-guard.mjs [guard flags] -- claude plugin eval . [eval flags]
//
//   --timeout-minutes <n>    EVAL_TIMEOUT_MINUTES   default 60, at most 1440; there is no way to switch it off
//   --max-cost-usd <n|none>  EVAL_MAX_COST_USD      default 30; added to the command as --max-cost-usd
//   --runs <n|none>          EVAL_RUNS              default 2; added to the command as --runs
//   --grace-seconds <n>                             default 10, at most 60; time between SIGTERM and SIGKILL
//   --log <file>                                    also append the guard's own lines to this file
//
// A flag beats its variable, and a blank variable counts as unset. Everything after `--` is passed on unchanged.
// The two eval flags are added at the end, and only when the command does not carry its own; `none` adds nothing.
//
// Exit codes: the command's own (`claude plugin eval` uses 1 for a missed threshold, 2 for the cost ceiling),
// 124 timed out, 64 bad guard flags, 127 the command could not start, 128+n ended by signal n.
//
// Where the defaults come from (the eval-results branch and evals/history, 2026-10-04 to 2026-12-24):
//   60 min  the longest eval took 42 min (run 42791510792); most took under 25.
//   $30     a window ran out at about $48 of eval spend (evals/history/STEP7.md, section 11). The dearest batch on
//           Fable 5.2 was $26.62 (run 42782302460), so a normal batch fits and one eval cannot take a whole window.
//           The CLI checks the ceiling before each run starts, so the runs in flight can still go over it.
//   2 runs  what evals/README.md measures the suite with; the CLI's own default is 3.

import { spawn, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { constants } from "node:os";

const isWindows = process.platform === "win32";
const number = (max) => (v) => /^\d+(\.\d+)?$/.test(v) && Number(v) > 0 && Number(v) <= max;
const FLAGS = {
  "--timeout-minutes": { env: "EVAL_TIMEOUT_MINUTES", value: "60", ok: number(1440), want: "a number above 0, at most 1440" },
  "--max-cost-usd": { env: "EVAL_MAX_COST_USD", value: "30", ok: (v) => v === "none" || number(Infinity)(v), want: "a number above 0, or none" },
  "--runs": { env: "EVAL_RUNS", value: "2", ok: (v) => v === "none" || /^[1-9]\d*$/.test(v), want: "a whole number above 0, or none" },
  "--grace-seconds": { value: "10", ok: number(60), want: "a number above 0, at most 60" },
  "--log": { value: "", ok: (v) => v !== "", want: "a file path" },
};

function refuse(message) {
  console.error(`eval-guard: ${message}`);
  process.exit(64);
}

// ---------- flags ----------
const argv = process.argv.slice(2);
const split = argv.indexOf("--");
if (split === -1 || split === argv.length - 1) refuse("usage: eval-guard.mjs [guard flags] -- <command> [args...]");
const own = argv.slice(0, split);
const [command, ...args] = argv.slice(split + 1);

const set = {};
for (const [name, f] of Object.entries(FLAGS)) {
  set[name] = f.value;
  const fromEnv = f.env && process.env[f.env]?.trim();
  if (!fromEnv) continue;
  if (!f.ok(fromEnv)) refuse(`${f.env} must be ${f.want}, got "${fromEnv}"`);
  set[name] = fromEnv;
}
const given = new Set();
while (own.length) {
  const [, name, inline] = own.shift().match(/^([^=]*)(?:=(.*))?$/s);
  const f = Object.hasOwn(FLAGS, name) ? FLAGS[name] : refuse(`unknown flag "${name}" (the command goes after --)`);
  const value = inline ?? own.shift() ?? "";
  if (!f.ok(value)) refuse(`${name} must be ${f.want}, got "${value}"`);
  set[name] = value;
  given.add(name);
}

// A closed terminal or pipe must not crash the guard before it has stopped the command.
for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
function say(line) {
  console.error(`eval-guard: ${line}`);
  try {
    if (set["--log"]) appendFileSync(set["--log"], `eval-guard: ${line}\n`);
  } catch (e) {
    // A log that cannot be written must not keep the guard from doing its job.
    console.error(`eval-guard: cannot write the log: ${e.message}`);
  }
}

const shown = ["--max-cost-usd", "--runs"].map((name) => {
  if (args.some((a) => a === name || a.startsWith(`${name}=`))) {
    if (given.has(name)) refuse(`${name} is given both to the guard and to the command; keep one`);
    return `${name} from the command`;
  }
  if (set[name] === "none") return `${name} not set by the guard`;
  args.push(name, set[name]);
  return `${name} ${set[name]}`;
});
const timeout = `${set["--timeout-minutes"]} min`;
say(`caps: timeout ${timeout}, ${shown.join(", ")}`);

// ---------- run ----------
// POSIX: the command leads its own process group, so one signal reaches everything it started.
const child = spawn(command, args, { stdio: "inherit", detached: !isWindows });

// The command's group plus the group of every descendant, since a tool may start its shells in groups of their own.
function processGroups() {
  const found = new Set([child.pid]);
  const { stdout } = spawnSync("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid="], { encoding: "utf8", timeout: 5000 });
  const rows = (stdout ?? "").trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const family = new Set([child.pid]);
  for (let before = 0; before !== family.size; ) {
    before = family.size;
    for (const [pid, ppid, pgid] of rows) {
      if (!family.has(ppid)) continue;
      family.add(pid);
      if (pgid > 1) found.add(pgid);
    }
  }
  return found;
}
function signalGroup(pgid, signal) {
  try {
    return process.kill(-pgid, signal);
  } catch (e) {
    return e.code === "EPERM";
  }
}

let isStopping = false;
function stop(exitCode) {
  if (isStopping) return;
  isStopping = true;
  if (isWindows) {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", timeout: 10000 });
    process.exit(exitCode);
  }
  const groups = processGroups();
  for (const g of groups) signalGroup(g, "SIGTERM");
  const deadline = Date.now() + Number(set["--grace-seconds"]) * 1000;
  const poll = setInterval(() => {
    const isAlive = [...groups].some((g) => signalGroup(g, 0));
    if (isAlive && Date.now() < deadline) return;
    clearInterval(poll);
    if (isAlive) for (const g of new Set([...groups, ...processGroups()])) signalGroup(g, "SIGKILL");
    process.exit(exitCode);
  }, 100);
}

const timer = setTimeout(() => {
  say(`TIMEOUT: the command was still running after ${timeout} and was stopped; its results are missing or partial`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=Eval timed out::Stopped after ${timeout}`);
  stop(124);
}, Number(set["--timeout-minutes"]) * 60_000);

// The command is outside this process's group, so Ctrl+C or a cancelled job has to be passed on.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    // Node undoes nohup's "ignore SIGHUP". With no terminal on the output the run is detached: let it finish.
    if (signal === "SIGHUP" && !process.stdout.isTTY && !process.stderr.isTTY) return;
    if (!isStopping) say(`got ${signal}, stopping the command`);
    clearTimeout(timer);
    stop(128 + constants.signals[signal]);
  });
}
child.on("error", (e) => {
  clearTimeout(timer);
  say(`cannot start ${command}: ${e.message}`);
  process.exit(127);
});
child.on("exit", (code, signal) => {
  if (isStopping) return;
  process.exit(code ?? 128 + constants.signals[signal]);
});

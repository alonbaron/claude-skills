#!/usr/bin/env node
// Runs scripts/improve.mjs once a week on a Linux machine that has no cron: a SessionStart hook calls `hook`, which
// starts a run in the background when the last attempt is 7 or more days old. So a run starts with the first Claude
// session after the due time, not at a fixed hour.
//
//   node improve-weekly.mjs hook      for the SessionStart hook: silent, returns at once
//   node improve-weekly.mjs run       one run now, due or not; the pause file and the usage gate still apply
//   node improve-weekly.mjs stop      ends the run in progress
//   node improve-weekly.mjs status    the last result, and when the next run is due
//
// Pause: touch ~/.claude/improve.paused. Resume: delete it. It blocks new runs; `stop` ends one.
//
// Everything else is in ~/.claude/improve/: config.json, state.json, lock and logs/. config.json stays on the machine,
// because this repo is public:
//   {"plugin": "<checkout kept on main, whose scripts/improve.mjs runs>", "repo": "<the repo to improve>",
//    "from": ["<repo the loop ran in>", ...], "ledgers": ["<those of them that must have a ledger folder>", ...],
//    "usageCmd": "<prints '5-hour window: N% used' and 'weekly: N% used'>"}
//
// The attempt is recorded before the run starts, so a run that fails or dies is not paid for again that week. A start
// the usage gate refuses is no attempt: the next session tries again. GitHub gets a result code and nothing else, as
// the input of improve-heartbeat.yml in the repo to improve; one that could not be sent is sent again later.

import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const LIMITS = { maxCost: 5, evalMaxCost: 20, ms: 4 * 3600000, fiveHour: 50, weekly: 70 };
const WEEK = 7 * 86400000;
const HEALTHY = ["none", "pr", "paused", "stopped"]; // every other code turns the workflow red
const BUSY = 75; // flock's exit code when another run holds the lock
const self = fileURLToPath(import.meta.url);
const home = join(homedir(), ".claude", "improve");
const paused = join(homedir(), ".claude", "improve.paused");
const stateFile = join(home, "state.json");
const say = (t) => console.log(`${new Date().toISOString()} ${t}`);

// ---------- state ----------
/** A missing file is a first run. A broken one throws: guessing "never ran" could pay for a run at every session. */
const readState = () => (existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {});
function writeState(state) {
  writeFileSync(`${stateFile}.new`, JSON.stringify(state, null, 2));
  renameSync(`${stateFile}.new`, stateFile);
}
const isOld = (at, now) => !at || now - Date.parse(at) >= WEEK;
/** Whether a session start has anything to do: a run, a result still to send, a dead run to record, a paused week to report. */
export function hasWork(state, isPaused, now = Date.now()) {
  return Boolean(state.running || state.unsent || (isPaused ? isOld(state.lastReport, now) : isOld(state.lastAttempt, now)));
}

// ---------- the usage gate ----------
/** Why a run may not start on this reading, or null. No reading is a reason too. */
export function gate(text) {
  const read = (name) => Number(text.match(new RegExp(`^${name}: (\\d+(?:\\.\\d+)?)% used`, "m"))?.[1] ?? NaN);
  const [five, week] = [read("5-hour window"), read("weekly")];
  if (Number.isNaN(five) || Number.isNaN(week)) return "usage could not be read";
  if (five >= LIMITS.fiveHour) return `the 5-hour window is at ${five}% (limit: under ${LIMITS.fiveHour}%)`;
  if (week >= LIMITS.weekly) return `the week is at ${week}% (limit: under ${LIMITS.weekly}%)`;
  return null;
}

// ---------- the run ----------
/** The result code of a finished launcher. It exits 0 with a patch only saved on this machine, which someone must read. */
export function resultOf(code, out) {
  if (code !== 0) return "failed";
  if (/^.+ needs a change a run may not make\. Nothing was published\.$/m.test(out)) return "report";
  if (/^(fixed|rejected): https:\/\/\S+$/m.test(out)) return "pr";
  if (/^(no repeated problem|nothing to fix): /m.test(out)) return "none";
  return "failed";
}

function family(pid) {
  const rows = spawnSync("ps", ["-eo", "pid=,ppid="], { encoding: "utf8" }).stdout.trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const out = [pid];
  for (const p of out) out.push(...rows.filter(([, parent]) => parent === p).map(([child]) => child));
  return out;
}
const signal = (pid, name) => {
  try {
    return process.kill(pid, name);
  } catch {
    return false;
  }
};
/** Ends a process and all it started, whatever process group they are in. The list is read first: orphans lose their parent. */
async function killFamily(pid, graceMs) {
  const all = family(pid);
  for (const p of all) signal(p, "SIGTERM");
  for (const end = Date.now() + graceMs; Date.now() < end && all.some((p) => signal(p, 0)); ) await new Promise((r) => setTimeout(r, 100));
  for (const p of new Set(all.flatMap(family))) signal(p, "SIGKILL");
}

/** Runs a command into `log` and answers {code, ended}; `ended` says why it was cut short: timeout, stopped or interrupted. */
export function supervise(cmd, args, { log, ms, cwd, env, graceMs = 15000 }) {
  return new Promise((done) => {
    const fd = openSync(log, "a", 0o600);
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", fd, fd], detached: true });
    closeSync(fd);
    let ended = null;
    let killing = null;
    const end = (why) => {
      if (ended) return;
      ended = why;
      killing = killFamily(child.pid, graceMs);
    };
    const timer = setTimeout(end, ms, "timeout");
    // SIGINT is `stop` or Ctrl-C. The others come from the machine, so that run counts as cut off.
    const on = { SIGINT: "stopped", SIGTERM: "interrupted", SIGHUP: "interrupted" };
    const handlers = Object.entries(on).map(([s, why]) => [s, () => end(why)]);
    for (const [s, h] of handlers) process.on(s, h);
    const finish = async (code) => {
      clearTimeout(timer);
      await killing;
      for (const [s, h] of handlers) process.off(s, h);
      done({ code, ended });
    };
    child.on("error", () => finish(127));
    child.on("exit", finish);
  });
}

/** The run's environment: without the parent session's own marks, and without a key or a provider that bills outside the usage gate. */
function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(ALON_SKILLS_|ANTHROPIC_|CLAUDE_CODE_(SESSION|CHILD|MESSAGING|ENTRYPOINT|USE|OAUTH)_?)|^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT)$/.test(k)) delete env[k];
  // A hook can start with a short PATH, and a per-shell node folder can go away while the run is on.
  env.PATH = [dirname(process.execPath), join(homedir(), ".local", "bin"), env.PATH].join(delimiter);
  return env;
}

/** Sends a code to GitHub. It is saved as unsent first, and a failure still unsent is never replaced by good news. */
function send(state, code, config, env) {
  if (!state.unsent || HEALTHY.includes(state.unsent) || !HEALTHY.includes(code)) state.unsent = code;
  writeState(state);
  const r = spawnSync("gh", ["workflow", "run", "improve-heartbeat.yml", "--ref", "main", "-f", `code=${code}`], { cwd: config.repo, env, encoding: "utf8", timeout: 60000 });
  if (r.status === 0) {
    state.lastReport = new Date().toISOString();
    if (state.unsent === code) delete state.unsent;
    writeState(state);
  }
  say(r.status === 0 ? `sent to GitHub: ${code}` : `not sent to GitHub (${code}), kept for later: ${String(r.stderr || r.error?.message).trim().split("\n")[0]}`);
}

/** Whether a recorded run is still going. A process id alone could belong to something else by now. */
function isLive(running) {
  const file = `/proc/${running?.pid}/cmdline`;
  const args = existsSync(file) ? readFileSync(file, "utf8").split("\0") : [];
  return args.includes("locked") && args.some((a) => basename(a) === basename(self));
}

/** The body of `run`, under the lock. */
async function locked(isOnlyIfDue) {
  const state = readState();
  const config = JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
  const env = cleanEnv();
  const settle = (code, log) => {
    delete state.running;
    state.lastResult = { at: new Date().toISOString(), code, ...(log ? { log } : {}) };
    say(`result: ${code}`);
    send(state, code, config, env);
  };
  if (isLive(state.running)) {
    say("not started: another run is in progress"); // its flock was killed, and the lock with it
    return 0;
  }
  if (state.running) settle("interrupted", state.running.log);
  else if (state.unsent) send(state, state.unsent, config, env);

  const isPaused = () => existsSync(paused) && (say(`paused: ${paused} exists`), true);
  if (isPaused()) {
    if (isOld(state.lastReport, Date.now())) send(state, "paused", config, env);
    return 0;
  }
  if (isOnlyIfDue && !isOld(state.lastAttempt, Date.now())) return 0;

  const why = gate(spawnSync(config.usageCmd, { shell: true, env, encoding: "utf8", timeout: 180000 }).stdout ?? "");
  if (why) {
    say(`not started: ${why}. The next session tries again.`);
    return 0;
  }
  if (isPaused()) return 0; // reading the usage can take minutes
  state.lastAttempt = new Date().toISOString();
  const gone = [...config.from.filter((r) => !existsSync(r)), ...config.ledgers.map((r) => join(r, ".claude", "scratch", "build-loop", "runs")).filter((d) => !existsSync(d))];
  if (gone.length) {
    // The launcher reads a missing ledger as "no problems" and exits 0.
    say(`missing: ${gone.join(", ")}`);
    settle("no-ledger");
    return 1;
  }
  const log = join(home, "logs", `${state.lastAttempt.replace(/\D/g, "").slice(0, 14)}.log`);
  state.running = { pid: process.pid, at: state.lastAttempt, log };
  writeState(state);
  const args = [join(config.plugin, "scripts", "improve.mjs"), "run", "--repo", config.repo, ...config.from.flatMap((r) => ["--from", r]), "--max-cost", String(LIMITS.maxCost), "--eval-max-cost", String(LIMITS.evalMaxCost)];
  say(`started, caps $${LIMITS.maxCost} + $${LIMITS.evalMaxCost}, ${LIMITS.ms / 3600000} hours, log ${log}`);
  const r = await supervise(process.execPath, args, { log, ms: LIMITS.ms, cwd: config.repo, env });
  const code = r.ended ?? resultOf(r.code, readFileSync(log, "utf8"));
  settle(code, log);
  return HEALTHY.includes(code) ? 0 : 1;
}

// ---------- command line ----------
// -o: the lock is flock's alone, so a process the run leaves behind can't hold it.
const flock = (...args) => ["flock", ["-n", "-o", "-E", String(BUSY), join(home, "lock"), process.execPath, self, "locked", ...args]];

async function stop() {
  const { running } = readState();
  if (!isLive(running)) {
    say("no run in progress");
    return 0;
  }
  process.kill(running.pid, "SIGINT");
  for (let i = 0; i < 300 && readState().running; i++) await new Promise((r) => setTimeout(r, 100));
  const isDone = !readState().running;
  say(isDone ? "stopped" : `still stopping, see ${running.log}`);
  return isDone ? 0 : 1;
}

function status() {
  const s = readState();
  const local = (t) => new Date(t).toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" });
  console.log(`last attempt: ${s.lastAttempt ? local(s.lastAttempt) : "none"}`);
  console.log(`last result:  ${s.lastResult ? `${s.lastResult.code}${s.lastResult.log ? ` (${s.lastResult.log})` : ""}` : "none"}`);
  if (s.unsent) console.log(`not yet sent to GitHub: ${s.unsent}`);
  if (s.running) console.log(`running since ${local(s.running.at)}, pid ${s.running.pid}`);
  const due = s.lastAttempt ? `the first Claude session after ${local(Date.parse(s.lastAttempt) + WEEK)}` : "the next Claude session";
  console.log(`next run:     ${existsSync(paused) ? `paused (${paused})` : due}`);
  return 0;
}

async function main(argv) {
  const { positionals: [cmd, extra] } = parseArgs({ args: argv, allowPositionals: true });
  mkdirSync(join(home, "logs"), { recursive: true, mode: 0o700 });
  if (cmd === "locked") return locked(extra === "if-due");
  if (cmd === "stop") return stop();
  if (cmd === "status") return status();
  if (cmd === "hook") {
    // Nothing may reach stdout: Claude Code adds it to the session's context.
    if (!hasWork(readState(), existsSync(paused))) return 0;
    const fd = openSync(join(home, "logs", "weekly.log"), "a", 0o600);
    spawn(...flock("if-due"), { cwd: homedir(), stdio: ["ignore", fd, fd], detached: true }).unref();
    return 0;
  }
  if (cmd === "run") {
    const { status: code } = spawnSync(...flock(), { stdio: "inherit" });
    if (code === BUSY) say("not started: another run is in progress");
    return code ?? 1;
  }
  console.error("usage: improve-weekly.mjs hook | run | stop | status");
  return 2;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
    console.error(`improve-weekly: ${e.message}`);
    process.exit(1);
  });

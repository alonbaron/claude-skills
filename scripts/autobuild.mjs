#!/usr/bin/env node
// Unattended driver for the alon-skills build loop: fresh `claude -p` processes, each running the plugin workflow
// /alon-skills:build-loop for one TODO row (or, with --batch, a few light rows), then exiting.
//
//   node <plugin-root>/scripts/autobuild.mjs --tasks 5            up to 5 rows; one process per row by default
//   node <plugin-root>/scripts/autobuild.mjs --task 2.1           that row only
//   node <plugin-root>/scripts/autobuild.mjs --profile mechanical the rows' profile: auto (default), engine,
//                                                                 mechanical, docs or fix; beats the config's "profile"
//                                                                 (a config "rowProfiles" entry beats both for its row)
//   node <plugin-root>/scripts/autobuild.mjs --batch 3            up to 3 rows per process when the profile is light or
//                                                                 auto; the session's light rows share one batch review.
//                                                                 An engine row is built alone in its own session. Default 1.
//   node <plugin-root>/scripts/autobuild.mjs --dry-run            plumbing check: one session, no agents
//   node <plugin-root>/scripts/autobuild.mjs --repo <path>        repo to build (default: cwd)
//   node <plugin-root>/scripts/autobuild.mjs --config <path>      JSON merged into the workflow args
//                                                                 (default: <repo>/.claude/build-loop.json;
//                                                                 keys: models, efforts, profile, rowProfiles, batchReview, pushEachStage, maxFixRounds, skipLenses, scratch, pluginRoot (default: this plugin checkout))
//   node <plugin-root>/scripts/autobuild.mjs --plugin-dir <path>  load the plugin from a checkout for the session
//                                                                 (when alon-skills is not installed)
//   node <plugin-root>/scripts/autobuild.mjs --max-cost 10        stop once the run's reported cost reaches $10
//   node <plugin-root>/scripts/autobuild.mjs --max-minutes 45     stop once the run has taken 45 minutes
//   node <plugin-root>/scripts/autobuild.mjs --usage-cmd "<cmd>"  the usage gate: before each session run <cmd> (or
//                                                                 env AUTOBUILD_USAGE_CMD) and read the 5-hour window
//                                                                 from a line like "5-hour window: 36% used, resets ..."
//   node <plugin-root>/scripts/autobuild.mjs --usage-log <file>   the run log the gate measures each profile's cost
//                                                                 from (or env AUTOBUILD_USAGE_LOG; default none), e.g.
//                                                                 a task-log.tsv of tab-separated runs
//
// Stops when a session reports anything other than "reached maxTasks" or an engine row ending a batch session (no
// eligible row, blocked, dirty tree), when claude exits non-zero, or when the result is a usage-limit or rate-limit
// error. A session cut short (usage limit, a cap, a crash) prints a "resume with:" line: running it again resumes
// the row from its branch (build-loop's tracked .build-loop/<id>.json and Build-Loop-Stage commits); the driver
// never resets or cleans the branch. Edits the cut stage left uncommitted make the planner stop on a dirty tree, so
// look at "git status" first.
// Caps cover the whole run, every session together, and end it with exit code 4 and a "stopped: --max-..." line.
// --max-cost counts the cost claude reports (API-equivalent dollars on a subscription); each session also gets
// what is left as --max-budget-usd, so claude ends a session that crosses it. --max-minutes is wall-clock time;
// when it runs out mid-session the driver stops claude. Either can cut a task off: its row stays "[IN PROGRESS]".
// Usage gate (docs/task-profiles.md, "The usage-window rule"): a session starts only if the window's used % plus the
// measured cost of its profile is at most 100. The measured cost is the median 5-hour delta of that profile's runs in
// the --usage-log file (auto or unknown counts as engine; a light --batch session is its rows plus one batch review);
// a profile with no measured run takes the largest delta measured for any profile, and with no measured run at all
// the gate goes by the reading alone (start while it is under 100%) and says no measurement exists. The gate line
// names the value used and how many runs it came from. Over 100, the run ends with exit code 3, a
// "stopped: usage gate ..." line that carries the reset time, and the "resume with:" line. The command runs through
// the shell with a 3-minute limit; whatever it exits with, only its output is read. No reading in the output is a
// warning and the session starts. With no command at all the gate is off: one warning line, nothing else changes.
// Flow picker (docs/task-profiles.md, "Flow picker"): with no profile named, a --task row's flow label prices the
// session (light as mechanical, loop as engine). When a loop session does not fit but a light one does, the session starts under usage
// pressure with one row: a row with no label runs light, and the gate line says so. A loop row is not started; the
// session then ends with "usage pressure: ...", and the run ends as the gate ends it (exit code 3, "resume with:").
// Every session runs with ALON_SKILLS_GUARD=1, which keeps the plugin's PreToolUse guard (hooks/guard.mjs) on.
// Lock: <repo>/.claude/scratch/build-loop/.lock (pid + time; a lock whose pid is dead is stale and replaced).
// Log:  <repo>/.claude/scratch/build-loop/autobuild.log (UTF-8, appended).
// Ledger: <repo>/.claude/scratch/build-loop/runs/<id>.jsonl, one per run: its stages, its sessions and how it ended
// (scripts/ledger.mjs writes it and documents the rows; "ledger.mjs report" reads every run of the repo).
// Progress: each stage is printed as it starts ("> Phase: label") and finishes ("< Phase: label -> summary"), from
// the rows the ledger gained. The ledger's writer learns the stages from the Workflow journal under
// ~/.claude/projects, a layout that is Claude Code internal and undocumented; if it is absent the driver stays
// silent, the ledger holds the session rows alone, and the final JSON result is still read.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, appendFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { openLedger } from "./ledger.mjs";
import { flowGate, isPressureStop, measureRuns, parseArgs, pressureArgs, resumeCommand, sessionArgs, sessionContinues } from "./autobuild-args.mjs";
import { findRow, parseFlowLabel } from "./flow.mjs";

// ---------- args ----------
const argv = process.argv.slice(2);
const parsed = parseArgs(argv);
if (parsed.help) {
  const lines = readFileSync(new URL(import.meta.url)).toString().split("\n").slice(1);
  const header = lines.slice(0, lines.findIndex((l) => !l.startsWith("//")));
  console.log(header.map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
  process.exit(0);
}
if (parsed.error) {
  console.error(parsed.error);
  process.exit(2);
}
const { repo, task, dryRun, tasks, configPath, pluginDir, maxCost, maxMinutes, profile, batch } = parsed;
const usageCmd = parsed.usageCmd || process.env.AUTOBUILD_USAGE_CMD || "";
const usageLog = parsed.usageLog || (process.env.AUTOBUILD_USAGE_LOG ? resolve(process.env.AUTOBUILD_USAGE_LOG) : "");
const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = fileURLToPath(import.meta.url);

if (!existsSync(join(repo, ".git"))) {
  console.error(`not a git repo: ${repo}`);
  process.exit(2);
}
let config = {};
if (existsSync(configPath)) {
  try {
    config = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (e) {
    console.error(`config ${configPath} is not valid JSON: ${e.message}`);
    process.exit(2);
  }
}

// ---------- log + lock ----------
const stateDir = join(repo, ".claude", "scratch", "build-loop");
mkdirSync(stateDir, { recursive: true });
const logPath = join(stateDir, "autobuild.log");
const lockPath = join(stateDir, ".lock");
// Commits are the repo owner's alone. Claude Code adds a Co-Authored-By trailer by default, and a
// Claude-Session trailer in web and Remote Control sessions; a prompt rule alone did not stop either
// (measured 2026-09-24: 3/3 commits carried both by default, 0/3 with this file).
const settingsPath = join(stateDir, "session-settings.json");
writeFileSync(settingsPath, JSON.stringify({ attribution: { commit: "", pr: "", sessionUrl: false } }), "utf8");
const stamp = () => {
  const d = new Date();
  const two = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
function say(text) {
  const line = `[${stamp()}] ${text}`;
  console.log(line);
  appendFileSync(logPath, line + "\n", "utf8");
  return text;
}
function raw(text) {
  appendFileSync(logPath, text + "\n", "utf8");
}
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}
if (existsSync(lockPath)) {
  let other = null;
  try {
    other = JSON.parse(readFileSync(lockPath, "utf8"));
  } catch {}
  if (other && Number.isInteger(other.pid) && pidAlive(other.pid)) {
    console.error(`another autobuild (pid ${other.pid}, started ${other.time}) holds ${lockPath}; not starting a second one on the same tree`);
    process.exit(3);
  }
  say(`stale lock from pid ${other ? other.pid : "?"} replaced`);
  try {
    unlinkSync(lockPath);
  } catch {}
}
try {
  // "wx" fails if the file exists, so two drivers started together cannot both take the lock.
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, time: new Date().toISOString(), repo }), { encoding: "utf8", flag: "wx" });
} catch (e) {
  console.error(`could not take ${lockPath} (${e.code}); another autobuild may be starting on the same tree`);
  process.exit(3);
}
const releaseLock = () => {
  try {
    unlinkSync(lockPath);
  } catch {}
};
process.on("exit", releaseLock);
let current = null; // the running claude child, stopped with the driver so the lock never outlives it
for (const sig of ["SIGINT", "SIGTERM"])
  process.on(sig, () => {
    if (current) stopChild(current);
    process.exit(130);
  });

// ---------- progress: the stage rows the ledger gained ----------
const count = (a) => (Array.isArray(a) ? a.length : 0);
function summarize(label, r) {
  const role = String(label).split(":")[0];
  if (!r || typeof r !== "object") return "(no result)";
  switch (role) {
    case "plan":
      if (r.staleBlocked) return `stale row ${r.staleBlocked.taskId}: ${r.staleBlocked.reason}`;
      return r.taskId ? `picked ${r.taskId} on ${r.branch}${r.resuming ? " (resuming)" : ""}${r.flowLabel ? ` ${r.flowLabel}` : ""}; carried notes: ${count(r.leftForThisTask)}` : `stop: ${r.stopReason}`;
    case "scout":
      return `${count(r.files)} files, ${count(r.tests)} tests, ${count(r.docSections)} doc sections`;
    case "spec":
      return r.stopReason ? `stop: ${r.stopReason}` : `spec at ${r.specPath}; docs changed: ${count(r.docsChanged) ? r.docsChanged.join(", ") : "none"}; unverified APIs: ${count(r.unverifiedApis)}`;
    case "research":
      return `research at ${r.researchPath}; still unverified: ${count(r.unverifiedRemaining)}`;
    case "build": {
      const lines = [`ok=${r.ok} commits=${count(r.commits)} tests=${r.testsPassed ? "pass" : "FAIL"} lint=${r.lintPassed ? "pass" : "FAIL"} deviations=${count(r.deviations)}`];
      for (const c of r.commits || []) lines.push(`      ${c}`);
      for (const d of r.deviations || []) lines.push(`      deviation: ${d}`);
      if (r.blockedReason) lines.push(`      BLOCKED: ${r.blockedReason}`);
      return lines.join("\n");
    }
    case "measure":
      return `${r.filesChanged} files, ${r.linesChanged} lines${r.docsOnly ? ", docs only" : ""}${r.touchesTrustBoundary ? ", trust boundary" : ""}`;
    case "refute": {
      const lines = [`${String(r.verdict).toUpperCase()} blocking=${count(r.blocking)} advisory=${count(r.advisory)} testsRan=${r.testsRan}`];
      for (const f of r.blocking || []) lines.push(`      BLOCK ${f.file}:${f.line ?? "-"} ${f.issue}`);
      for (const f of r.advisory || []) lines.push(`      note  ${f.file}:${f.line ?? "-"} ${f.issue}`);
      return lines.join("\n");
    }
    case "arbiter":
      return (r.rulings || []).map((x) => `${x.key} ${x.ruling}: ${x.reason}`).join("; ") || "no rulings";
    case "fix": {
      const lines = [`fixed=${count(r.fixed)} disputed=${count(r.notFixed)} commits=${count(r.commits)}`];
      for (const x of r.notFixed || []) lines.push(`      disputed: ${x.key}: ${x.reason}`);
      return lines.join("\n");
    }
    case "review": {
      const lines = [`${String(r.verdict).toUpperCase()} blocking=${count(r.blocking)} advisory=${count(r.advisory)}`];
      for (const f of r.blocking || []) lines.push(`      BLOCK ${f.taskId || ""} ${f.file}:${f.line ?? "-"} ${f.issue}`);
      return lines.join("\n");
    }
    case "verify": {
      const lines = [`${String(r.verdict).toUpperCase()} ran=${count(r.ran)} failures=${count(r.failures)} skipped=${count(r.skipped)}`];
      for (const x of r.failures || []) lines.push(`      FAIL ${x}`);
      return lines.join("\n");
    }
    case "close":
      if (Array.isArray(r.commits)) return r.ok ? `batch-review notes written, commits ${r.commits.join(", ") || "none"}` : "batch-review notes reported not ok";
      return r.ok ? `row updated, commit ${r.commit || "?"}` : "close reported not ok";
    default:
      return JSON.stringify(r).slice(0, 200);
  }
}
function progress(rows) {
  for (const row of rows) {
    if (row.type === "stage-start") say(`  > ${row.phase}: ${row.label}`);
    else if (row.type === "stage" && row.outcome === "died") say(`  < ${row.phase}: ${row.label} -> (stopped without a result)`);
    else if (row.type === "stage" && row.outcome !== "cut") say(`  < ${row.phase}: ${row.label} -> ${summarize(row.label, row.result)}`);
  }
}
// A ledger that cannot be written must not end a build: the first failure is said once and the run goes on.
let isLedgerBroken = false;
function ledgerDo(write) {
  try {
    return write() ?? [];
  } catch (e) {
    if (!isLedgerBroken) say(`ledger: write failed (${e.message}); the run goes on without it`);
    isLedgerBroken = true;
    return [];
  }
}

// ---------- one headless session ----------
// On Windows the child is the cmd.exe that runs the claude shim; kill() would end the shell and leave claude running.
function stopChild(child) {
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else {
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), 10000).unref();
  }
}
function runSession(wfArgs, budgetUsd, msLeft) {
  return new Promise((done) => {
    const prompt = `Use the Workflow tool with name alon-skills:build-loop and args ${JSON.stringify(wfArgs)}. Wait for it to finish. Reply with only the JSON object it returned, no prose.`;
    const cliArgs = ["-p", "--model", "fable", "--permission-mode", "auto", "--allowedTools", "Workflow", "--output-format", "json"];
    const quote = (p) => (process.platform === "win32" ? JSON.stringify(p) : p);
    cliArgs.push("--settings", quote(settingsPath));
    if (pluginDir) cliArgs.push("--plugin-dir", quote(resolve(pluginDir)));
    // Measured 2026-12-08, CLI 2.1.328: past the budget claude exits 1 with subtype "error_max_budget_usd".
    if (budgetUsd !== null) cliArgs.push("--max-budget-usd", budgetUsd.toFixed(2));
    const env = {
      ...process.env,
      CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: process.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS || "7200000",
      ALON_SKILLS_GUARD: "1",
    };
    // A session's stages are named by their transcripts. A name left in this process's environment would name
    // every stage whose transcript the guard could not read, so it is not passed on.
    delete env.ALON_SKILLS_STAGE;
    // On Windows `claude` is a .cmd shim, which Node only runs through a shell; one command string avoids
    // the args-with-shell deprecation. Every arg is a plain token or JSON-quoted there; elsewhere no shell, no quotes.
    const child =
      process.platform === "win32"
        ? spawn(`claude ${cliArgs.join(" ")}`, { cwd: repo, env, shell: true, stdio: ["pipe", "pipe", "pipe"] })
        : spawn("claude", cliArgs, { cwd: repo, env, stdio: ["pipe", "pipe", "pipe"] });
    current = child;
    let out = "";
    let err = "";
    let timedOut = false;
    const clock =
      msLeft === null
        ? null
        : setTimeout(() => {
            timedOut = true;
            stopChild(child);
          }, msLeft);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    let settled = false;
    const finish = (code, note = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(clock);
      current = null;
      done({ code, out, err: err + note, timedOut });
    };
    child.on("error", (e) => finish(-1, `\nspawn failed: ${e.message}`));
    child.on("close", (code) => finish(code));
    // A process the stopped claude left behind can hold its pipes open; past the cap the driver does not wait for it.
    child.on("exit", (code) => {
      if (timedOut) finish(code);
    });
    child.stdin.end(prompt, "utf8"); // prompt via stdin: no shell quoting of JSON on any platform
  });
}
function parseResult(out) {
  let doc = null;
  try {
    doc = JSON.parse(out);
  } catch {
    // stream noise before the JSON document: take the last top-level object
    const m = out.match(/\{[\s\S]*\}\s*$/);
    if (m) {
      try {
        doc = JSON.parse(m[0]);
      } catch {}
    }
  }
  if (!doc) return { doc: null, stopped: null, rows: 0 };
  const text = typeof doc.result === "string" ? doc.result : "";
  let stopped = null;
  let rows = 0; // rows the session worked on (its result's tasks)
  const inner = text.match(/\{[\s\S]*\}/);
  if (inner) {
    try {
      const o = JSON.parse(inner[0]);
      stopped = o.stoppedBecause ?? null;
      rows = Array.isArray(o.tasks) ? o.tasks.length : 0;
    } catch {}
  }
  return { doc, stopped, rows };
}
// A reply that carries stoppedBecause finished normally, and its text holds task rows and commit hashes that
// can contain "rate limit" or "429"; only a reply without one is checked against the limit messages.
const usageLimited = (doc, text, stopped) =>
  Boolean(doc && doc.api_error_status === 429) ||
  (!stopped && /you've hit your (session|usage) limit|usage limit reached|rate limit|\b429\b/i.test(text || ""));

// ---------- main ----------
let branch = "?";
try {
  branch = readFileSync(join(repo, ".git", "HEAD"), "utf8").trim().replace(/^ref: refs\/heads\//, "");
} catch {}
const caps = [maxCost !== null ? `$${maxCost}` : "", maxMinutes !== null ? `${maxMinutes} min` : ""].filter(Boolean).join(", ");
say(`autobuild in ${repo} (branch ${branch}): ${dryRun ? "dry run" : task ? `task ${task}` : `up to ${tasks} task(s)`}${Object.keys(config).length ? `, config ${configPath}` : ""}${profile ? `, profile ${profile}` : ""}${batch > 1 ? `, batch ${batch}` : ""}${caps ? `, caps ${caps}` : ""}`);

const startedAt = Date.now();
const deadline = maxMinutes === null ? null : startedAt + maxMinutes * 60000;
const minutes = () => ((Date.now() - startedAt) / 60000).toFixed(1);
const CUT_OFF = 'the task was cut off, so check "git status" and the row\'s status in TODO_WORKFLOW.md before the next run';
// A session cut short leaves its row "[IN PROGRESS]" with the tracked state on its branch; the same command resumes it.
const resumeHint = () => say(`resume with: ${resumeCommand(scriptPath, argv)} (the row continues from its branch at the first stage not recorded complete)`);
let spent = 0; // dollars claude reported for the sessions of this run
let rowsDone = 0; // rows the sessions of this run worked on; --tasks bounds it
let exitCode = 0;
// The ledger's run-end row is the machine-readable form of the "stopped: ..." line: `ending` is how the run ended.
// A ledger that cannot even be started (its directory cannot be made) is a run without one, not a run that fails.
const NO_LEDGER = { path: "(not written)", session: () => ({ tick: () => [], close: () => [] }), end: () => null };
let ledger = NO_LEDGER;
ledgerDo(() => {
  ledger = openLedger(repo, { driver: "autobuild", branch, tasks, task: task || null, dryRun, maxCost, maxMinutes });
});
let ending = { outcome: "done", reason: "" };
// A driver that exits any other way (Ctrl+C, a crash) still closes the ledger: end() writes its row once.
process.on("exit", (code) => ledgerDo(() => ledger.end({ outcome: "interrupted", exit: code, reason: "the driver exited before the run ended" })));
// The --task row's flow label in the working tree's TODO_WORKFLOW.md: "light", "loop", or null (no label, no row).
function taskLabel() {
  if (!task) return null;
  try {
    const row = findRow(readFileSync(join(repo, "TODO_WORKFLOW.md"), "utf8"), task);
    const label = row && parseFlowLabel(row.line);
    return label ? label.flow : null;
  } catch {
    return null;
  }
}
// The run log, read again before each session (it grows between them). null: no log, so no measurement.
function measuredRuns() {
  if (!usageLog) return null;
  try {
    return measureRuns(readFileSync(usageLog, "utf8"));
  } catch (e) {
    say(`warning: usage log ${usageLog} not read (${e.code || e.message}): no measurement`);
    return null;
  }
}
if (!usageCmd && !dryRun) say("warning: usage gate off (no --usage-cmd and no AUTOBUILD_USAGE_CMD): sessions start without a look at the 5-hour window");
for (let i = 1; i <= tasks && rowsDone < tasks; i++) {
  if (maxCost !== null && maxCost - spent < 0.01) {
    ending = { outcome: "cap:max-cost", reason: say(`stopped: --max-cost $${maxCost} reached ($${spent.toFixed(2)} reported over ${i - 1} session(s)); session ${i} not started`) };
    exitCode = 4;
    break;
  }
  if (deadline !== null && Date.now() >= deadline) {
    ending = { outcome: "cap:max-minutes", reason: say(`stopped: --max-minutes ${maxMinutes} reached (${minutes()} min elapsed); session ${i} not started`) };
    exitCode = 4;
    break;
  }
  let wfArgs = sessionArgs({ config, pluginRoot, dryRun, task, profile, batch, rowsLeft: tasks - rowsDone });
  if (usageCmd && !dryRun) {
    const read = spawnSync(usageCmd, { shell: true, encoding: "utf8", timeout: 180000 });
    const gate = flowGate(`${read.stdout || ""}\n${read.stderr || ""}`, { config, profile, task, rows: wfArgs.maxTasks || 1, label: taskLabel(), measured: measuredRuns() });
    if (gate.verdict === "wait") {
      ending = { outcome: "gate:usage", reason: say(`stopped: ${gate.message}; session ${i} not started`) };
      resumeHint();
      exitCode = 3;
      break;
    }
    if (gate.pressure) wfArgs = pressureArgs(wfArgs, gate.pressure);
    say(gate.verdict === "ok" ? gate.message : `warning: ${gate.message}; starting anyway`);
  }
  say(`session ${i}/${tasks} starting`);
  const since = Date.now() - 2000;
  const session = ledger.session(i, since);
  const tick = () => progress(ledgerDo(session.tick));
  const timer = setInterval(tick, 15000);
  const r = await runSession(wfArgs, maxCost === null ? null : maxCost - spent, deadline === null ? null : Math.max(0, deadline - Date.now()));
  const endedAt = Date.now();
  clearInterval(timer);
  await sleep(500);
  tick();

  const { doc, stopped, rows } = parseResult(r.out);
  if (doc) spent += Number(doc.total_cost_usd || 0);
  // The session's ledger row; a session that ends the run hands its outcome to the run-end row too.
  // usd stays null when claude reported no cost (a session stopped by --max-minutes).
  const closeSession = (outcome, reason, endsRun = true) => {
    const usd = doc && typeof doc.total_cost_usd === "number" ? doc.total_cost_usd : null;
    ledgerDo(() => session.close({ outcome, reason, endedAt, usd, sessionId: doc?.session_id, turns: doc?.num_turns, exit: r.code }));
    if (endsRun) ending = { outcome: outcome === "limit" ? "failed" : outcome, reason };
  };
  if (r.timedOut) {
    closeSession("cap:max-minutes", say(`stopped: --max-minutes ${maxMinutes} reached during session ${i} (${minutes()} min elapsed); claude was stopped and reported no cost for it; ${CUT_OFF}`));
    raw(r.out.trim());
    raw(r.err.trim());
    resumeHint();
    exitCode = 4;
    break;
  }
  // Only claude's own budget stop counts here. A session that ended normally and crossed the cap is caught at the
  // top of the next round, and one that failed for another reason is reported as that failure below.
  if (maxCost !== null && doc && doc.subtype === "error_max_budget_usd") {
    closeSession("cap:max-cost", say(`stopped: --max-cost $${maxCost} reached during session ${i} ($${spent.toFixed(2)} reported in this run); ${CUT_OFF}`));
    raw(typeof doc.result === "string" ? doc.result.trim() : JSON.stringify(doc));
    resumeHint();
    exitCode = 4;
    break;
  }
  if (r.code !== 0) {
    closeSession("failed", say(`claude exited ${r.code}; stopping`));
    raw(r.out.trim());
    raw(r.err.trim());
    resumeHint();
    exitCode = 1;
    break;
  }
  if (!doc) {
    closeSession("failed", say("no JSON result from claude; stopping"));
    raw(r.out.trim());
    exitCode = 1;
    break;
  }
  say(`session ${doc.session_id || "?"} cost $${Number(doc.total_cost_usd || 0).toFixed(2)} turns ${doc.num_turns ?? "?"}`);
  raw(typeof doc.result === "string" ? doc.result.trim() : JSON.stringify(doc));
  if (usageLimited(doc, doc.result, stopped)) {
    closeSession("limit", say(`usage or rate limit hit: ${String(doc.result || "").slice(0, 160)}; stopping`));
    resumeHint();
    exitCode = 1;
    break;
  }
  if (!stopped) {
    closeSession("failed", say("no stoppedBecause in the reply; stopping"));
    exitCode = 1;
    break;
  }
  say(`session ${i} done: ${stopped}`);
  if (isPressureStop(stopped)) {
    // Under usage pressure the loop met a row it may not start (a loop row): the run ends as the gate ends it.
    closeSession("stopped", stopped, false);
    ending = { outcome: "gate:usage", reason: say(`stopped: ${stopped}`) };
    resumeHint();
    exitCode = 3;
    break;
  }
  // "stopped": the loop ended itself before building its task (no eligible row, a blocked build, a dirty tree).
  closeSession(sessionContinues(stopped) ? "ok" : "stopped", stopped, false);
  ending = { outcome: "done", reason: stopped };
  rowsDone += Math.max(1, rows);
  if (!sessionContinues(stopped)) {
    say(`loop ended: ${stopped}`);
    break;
  }
}
ledgerDo(() => ledger.end({ ...ending, exit: exitCode }));
say(`autobuild finished; see docs/handoff.md, ${logPath} and the ledger ${ledger.path}`);
process.exit(exitCode);

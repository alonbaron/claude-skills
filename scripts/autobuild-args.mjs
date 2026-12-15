// Argument parsing and workflow-args building for scripts/autobuild.mjs, kept apart so tests can check them without
// spawning claude (tests/autobuild-args.test.mjs). No side effects: nothing here reads the disk or exits.

import { join, resolve } from "node:path";

export const PROFILES = ["auto", "engine", "mechanical", "docs", "fix"];

// Returns the parsed options, or {error} with the message autobuild prints before exiting 2.
export function parseArgs(argv, cwd = process.cwd()) {
  const flag = (name) => argv.includes(name);
  const val = (name, dflt) => {
    const i = argv.indexOf(name);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : dflt;
  };
  if (flag("--help") || flag("-h")) return { help: true };
  const repo = resolve(val("--repo", cwd));
  const task = val("--task", "");
  const dryRun = flag("--dry-run");
  let tasks = Number(val("--tasks", "5"));
  if (!Number.isInteger(tasks) || tasks < 1) tasks = 5;
  if (task) tasks = 1;
  // A cap that does not parse stops the run: a typo must not turn into "no cap".
  // The bounds: claude's budget flag counts cents, and a timer past 2^31 ms (about 24.8 days) fires at once.
  const cap = (name, min, max) => {
    if (!flag(name)) return { n: null };
    const text = val(name, "");
    const n = Number(text);
    if (!text || !Number.isFinite(n) || n <= 0) return { error: `${name} needs a number above 0, got "${text}"` };
    if (n < min || n > max) return { error: `${name} takes ${min} to ${max}, got "${text}"` };
    return { n };
  };
  const cost = cap("--max-cost", 0.01, 100000);
  if (cost.error) return { error: cost.error };
  const mins = cap("--max-minutes", 0.01, 35000);
  if (mins.error) return { error: mins.error };
  let profile = null; // null: whatever the config says, else build-loop's default (auto)
  if (flag("--profile")) {
    profile = val("--profile", "");
    if (!PROFILES.includes(profile)) return { error: `--profile takes ${PROFILES.join(", ")}, got "${profile}"` };
  }
  let batch = 1;
  if (flag("--batch")) {
    const text = val("--batch", "");
    batch = Number(text);
    if (!Number.isInteger(batch) || batch < 1 || batch > 50) return { error: `--batch takes a whole number from 1 to 50, got "${text}"` };
  }
  // The usage reader (see usageGate below). autobuild.mjs falls back to the environment's AUTOBUILD_USAGE_CMD.
  const usageCmd = val("--usage-cmd", "");
  if (flag("--usage-cmd") && (!usageCmd || usageCmd.startsWith("--"))) return { error: `--usage-cmd needs a command, got "${usageCmd}"` };
  return {
    help: false,
    repo,
    task,
    dryRun,
    tasks,
    configPath: resolve(val("--config", join(repo, ".claude", "build-loop.json"))),
    pluginDir: val("--plugin-dir", ""),
    maxCost: cost.n,
    maxMinutes: mins.n,
    profile,
    batch,
    usageCmd,
  };
}

// ---------- the usage gate ----------
// docs/task-profiles.md, "The usage-window rule": a session may take the 5-hour window to 100%, and starts only if
// current% + estimate <= 100. The estimates are that page's priors, in percent of the window.
export const USAGE_ESTIMATES = { engine: 25, mechanical: 5, fix: 5, docs: 2, batchReview: 29 };
const LIGHT = ["mechanical", "fix", "docs"];

// The profile a session is priced at: the named row's own (a config "rowProfiles" entry for --task), else the run's
// (--profile, then the config). auto, none and anything unknown count as engine, the dearest.
export function gateProfile({ config = {}, profile = null, task = "" } = {}) {
  const row = task && config.rowProfiles && typeof config.rowProfiles === "object" ? config.rowProfiles[task] : null;
  const p = row || profile || config.profile;
  return LIGHT.includes(p) ? p : "engine";
}

// What one session is expected to take: the profile's prior per row, plus one batch review when a light session
// builds more than one row (--batch). An engine row is built alone, so engine is one prior whatever rows says.
export function usageEstimate(profile, rows = 1) {
  if (!LIGHT.includes(profile)) return USAGE_ESTIMATES.engine;
  const n = Number.isInteger(rows) && rows > 1 ? rows : 1;
  return USAGE_ESTIMATES[profile] * n + (n > 1 ? USAGE_ESTIMATES.batchReview : 0);
}

// The reading in a usage reader's output: {used, resets} from a line such as
//   5-hour window: 36% used, resets 15:40 Asia/Jerusalem (Tue 15 Dec), in 2h01m
// ("window 36%, resets <time>, weekly ..." reads too). null when no such line is there.
export function parseUsage(text) {
  const m = /window:?\s*(\d+(?:\.\d+)?)\s*%(?:\s*used)?(?:,\s*resets\s+([^\r\n]*))?/i.exec(String(text ?? ""));
  if (!m) return null;
  const resets = (m[2] ?? "").replace(/,\s*weekly\b.*$/i, "").trim();
  return { used: Number(m[1]), resets: resets || "unknown" };
}

// May a session of this profile start now? verdict "ok" or "wait" from the reader's output; "unknown" when it holds
// no reading (the caller warns and starts: a reader that is down must not stop every build).
export function usageGate(text, profile, rows = 1) {
  const estimate = usageEstimate(profile, rows);
  const what = `a session of profile ${LIGHT.includes(profile) ? profile : "engine"}${rows > 1 && LIGHT.includes(profile) ? ` (${rows} rows and a batch review)` : ""} is estimated at ${estimate}%`;
  const u = parseUsage(text);
  if (!u) return { verdict: "unknown", used: null, estimate, resets: null, message: `usage gate: no reading in the usage command's output; ${what}` };
  const isOk = u.used + estimate <= 100 + 1e-9;
  return {
    verdict: isOk ? "ok" : "wait",
    used: u.used,
    estimate,
    resets: u.resets,
    message: `usage gate: the 5-hour window is at ${u.used}% and ${what} (${u.used} + ${estimate} ${isOk ? "<=" : ">"} 100); it resets ${u.resets}`,
  };
}

// The gate with the flow picker's two rules on top (docs/task-profiles.md, "Flow picker"). They apply when no run
// option names a profile (profile auto), so the row's flow decides what the session costs:
//   - label: the --task row's flow label, "light" or "loop" (null: no label, or no row named). A label beats usage
//     pressure both ways: a light row is priced as light, a loop row as engine, and neither is changed.
//   - usage pressure: when a loop session does not fit the window but a light one does, the session starts with
//     `pressure` set (a one-line reason, passed to the loop as "usagePressure"): a row with no label runs light, and
//     a loop row is not started. A loop session still never starts when it would hit the limit.
// Returns usageGate's answer plus {pressure}.
const NAMED = ["engine", ...LIGHT];
export function flowGate(text, { config = {}, profile = null, task = "", rows = 1, label = null } = {}) {
  const row = task && config.rowProfiles && typeof config.rowProfiles === "object" ? config.rowProfiles[task] : null;
  if (NAMED.includes(row || profile || config.profile)) return { ...usageGate(text, gateProfile({ config, profile, task }), rows), pressure: null };
  if (label === "light") {
    const g = usageGate(text, "mechanical", rows);
    return { ...g, message: `${g.message}; row ${task} is labeled light`, pressure: null };
  }
  const g = usageGate(text, "engine", rows);
  if (label === "loop") return { ...g, message: `${g.message}; row ${task} is labeled loop`, pressure: null };
  const light = g.verdict === "wait" ? usageGate(text, "mechanical", 1) : null;
  if (!light || light.verdict !== "ok") return { ...g, pressure: null };
  const pressure = `the 5-hour window is at ${g.used}%: a loop session (${g.estimate}%) does not fit, a light one (${light.estimate}%) does`;
  return {
    ...light,
    pressure,
    message: `usage gate: ${pressure} (${g.used} + ${light.estimate} <= 100). Usage pressure: a row with no flow label runs light, a loop row is not started; the window resets ${g.resets}`,
  };
}
// A session under usage pressure builds one row, so the gate is read again before the next.
export function pressureArgs(wfArgs, pressure) {
  const { engineAlone, ...rest } = wfArgs;
  return { ...rest, maxTasks: 1, usagePressure: pressure };
}
// The loop's own stop under usage pressure: it met a loop row it may not start.
export const isPressureStop = (stopped) => /^usage pressure:/.test(String(stopped || ""));

// The workflow args for one session. rowsLeft: rows of the --tasks budget not built yet.
// --profile beats the config's "profile"; "rowProfiles" and every other config key pass through. Engine (explicit)
// stays one row per session; any other profile may take up to --batch rows, with engineAlone so that an engine row
// the auto classifier finds is still built alone.
export function sessionArgs({ config = {}, pluginRoot, dryRun = false, task = "", profile = null, batch = 1, rowsLeft = 1 }) {
  // pluginRoot: where the light profiles find scripts/affected-tests.mjs; autobuild lives in that plugin.
  const base = { pluginRoot, ...config };
  if (profile) base.profile = profile;
  if (dryRun) return { ...base, dryRun: true };
  if (task) return { ...base, task, maxTasks: 1 };
  const effective = base.profile || "auto";
  const rows = effective === "engine" ? 1 : Math.max(1, Math.min(batch, rowsLeft));
  return rows > 1 ? { ...base, maxTasks: rows, engineAlone: true } : { ...base, maxTasks: 1 };
}

// A session that stopped this way ended normally and the run goes on to the next session.
export const sessionContinues = (stopped) => /^(reached maxTasks|engine row )/.test(String(stopped || ""));

// The command that starts the run again with the same flags; build-loop resumes the row from its branch.
export function resumeCommand(scriptPath, argv) {
  const q = (s) => (/^[\w./:\\=@+-]+$/.test(s) ? s : `"${String(s).replace(/"/g, '\\"')}"`);
  return ["node", q(scriptPath), ...argv.map(q)].join(" ");
}

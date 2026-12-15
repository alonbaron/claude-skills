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
  // The run log the gate measures each profile's cost from. autobuild.mjs falls back to env AUTOBUILD_USAGE_LOG.
  const usageLog = val("--usage-log", "");
  if (flag("--usage-log") && (!usageLog || usageLog.startsWith("--"))) return { error: `--usage-log needs a file, got "${usageLog}"` };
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
    usageLog: usageLog ? resolve(cwd, usageLog) : "",
  };
}

// ---------- the usage gate ----------
// docs/task-profiles.md, "The usage-window rule": a session may take the 5-hour window to 100%, and starts only if
// current% + measured% <= 100. The measured % of a profile is the median window delta of its logged runs
// (measureRuns); there is no table of guesses (until 2026-12-15 there was: engine 25, mechanical 5, fix 5, docs 2,
// batch review 29, kept in that page as history).
const LIGHT = ["mechanical", "fix", "docs"];
const MEASURED = ["engine", ...LIGHT, "batchReview"];

// The profile a session is priced at: the named row's own (a config "rowProfiles" entry for --task), else the run's
// (--profile, then the config). auto, none and anything unknown count as engine, the dearest.
export function gateProfile({ config = {}, profile = null, task = "" } = {}) {
  const row = task && config.rowProfiles && typeof config.rowProfiles === "object" ? config.rowProfiles[task] : null;
  const p = row || profile || config.profile;
  return LIGHT.includes(p) ? p : "engine";
}

// One run of the run log (cc-runs/task-log.tsv; its columns: name, start, duration, "5h:<before>%-><after>%",
// cost_usd, exit, mode, then profile, model, effort, ci_first_try, review_blockers, tab separated). Its profile is
// the profile column's first word when that is engine, mechanical, fix or docs ("engine(auto)", "mechanical(light,
// label)"), and batchReview when the mode is batch-review; anything else (setup, prestep, a resume) has none. Its
// delta is after - before. null for a row that measures nothing: no profile, no reading ("->?"), a killed run (exit
// killed, 137 or 143), or after < before, which is a window reset between the two readings.
export function parseRunRow(line) {
  const cols = String(line).split("\t");
  const reading = /^5h:(\d+(?:\.\d+)?)%->(\d+(?:\.\d+)?)%$/.exec((cols[3] || "").trim());
  const exit = (cols[5] || "").trim().replace(/^exit:/, "");
  const mode = (cols[6] || "").trim().replace(/^mode:/, "");
  const word = /^([a-z]+)/i.exec((cols[7] || "").trim());
  const profile = mode === "batch-review" ? "batchReview" : word && MEASURED.includes(word[1].toLowerCase()) ? word[1].toLowerCase() : null;
  if (!profile || !reading || /^(killed|137|143)$/i.test(exit)) return null;
  const delta = Number(reading[2]) - Number(reading[1]);
  return delta < 0 ? null : { name: cols[0], profile, delta };
}

const median = (xs) => {
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

// The measured cost of each profile from the run log's text (several logs joined with newlines read as one):
// {byProfile: {<profile>: {value, runs}}, largest: {value, profile} | null, runs}. value is the median delta in
// percent of the window; largest is the biggest single delta of any profile, the fallback for a profile with no run.
export function measureRuns(text) {
  const rows = String(text ?? "").split(/\r?\n/).filter((l) => l.trim()).map(parseRunRow).filter(Boolean);
  const byProfile = {};
  for (const p of MEASURED) {
    const ds = rows.filter((r) => r.profile === p).map((r) => r.delta);
    if (ds.length) byProfile[p] = { value: median(ds), runs: ds.length };
  }
  let largest = null;
  for (const r of rows) if (!largest || r.delta > largest.value) largest = { value: r.delta, profile: r.profile };
  return { byProfile, largest, runs: rows.length };
}

// One profile's measured cost and where it came from, or null when the log holds no measured run at all.
function costOf(profile, measured) {
  const m = measured && measured.byProfile ? measured.byProfile[profile] : null;
  const name = profile === "batchReview" ? "batch review" : profile;
  if (m) return { value: m.value, source: `the median of ${m.runs} measured ${name} run${m.runs === 1 ? "" : "s"}` };
  if (measured && measured.largest) {
    const l = measured.largest;
    return { value: l.value, source: `no measured ${name} run, so the largest measured delta of any profile (${l.value}%, measured on profile ${l.profile === "batchReview" ? "batch review" : l.profile})` };
  }
  return null;
}

// What one session is expected to take: the profile's measured cost per row, plus one batch review when a light
// session builds more than one row (--batch). An engine row is built alone, so engine is one row whatever rows says.
// {estimate, source}; estimate null when no measurement exists.
export function usageEstimate(profile, rows = 1, measured = null) {
  const light = LIGHT.includes(profile);
  const n = light && Number.isInteger(rows) && rows > 1 ? rows : 1;
  const row = costOf(light ? profile : "engine", measured);
  const review = n > 1 ? costOf("batchReview", measured) : null;
  if (!row || (n > 1 && !review)) return { estimate: null, source: "no measured run in the usage log" };
  if (n === 1) return { estimate: row.value, source: row.source };
  return { estimate: row.value * n + review.value, source: `${n} x ${row.value}% (${row.source}) + ${review.value}% for the batch review (${review.source})` };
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
// no reading (the caller warns and starts: a reader that is down must not stop every build). measured: measureRuns'
// answer, or null with no log. With no measurement at all the gate goes by the reading alone: start while used < 100.
export function usageGate(text, profile, rows = 1, measured = null) {
  const { estimate, source } = usageEstimate(profile, rows, measured);
  const who = `a session of profile ${LIGHT.includes(profile) ? profile : "engine"}${rows > 1 && LIGHT.includes(profile) ? ` (${rows} rows and a batch review)` : ""}`;
  const what = estimate === null ? `no measurement exists for ${who} (no measured run in the usage log), so only the current reading counts` : `${who} is measured at ${estimate}% (${source})`;
  const u = parseUsage(text);
  if (!u) return { verdict: "unknown", used: null, estimate, resets: null, message: `usage gate: no reading in the usage command's output; ${what}` };
  if (estimate === null) {
    const isOk = u.used < 100;
    return { verdict: isOk ? "ok" : "wait", used: u.used, estimate, resets: u.resets, message: `usage gate: the 5-hour window is at ${u.used}% and ${what} (${u.used} ${isOk ? "<" : ">="} 100); it resets ${u.resets}` };
  }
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
export function flowGate(text, { config = {}, profile = null, task = "", rows = 1, label = null, measured = null } = {}) {
  const row = task && config.rowProfiles && typeof config.rowProfiles === "object" ? config.rowProfiles[task] : null;
  if (NAMED.includes(row || profile || config.profile)) return { ...usageGate(text, gateProfile({ config, profile, task }), rows, measured), pressure: null };
  if (label === "light") {
    const g = usageGate(text, "mechanical", rows, measured);
    return { ...g, message: `${g.message}; row ${task} is labeled light`, pressure: null };
  }
  const g = usageGate(text, "engine", rows, measured);
  if (label === "loop") return { ...g, message: `${g.message}; row ${task} is labeled loop`, pressure: null };
  const light = g.verdict === "wait" && g.estimate !== null ? usageGate(text, "mechanical", 1, measured) : null;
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

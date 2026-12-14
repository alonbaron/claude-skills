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
  };
}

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

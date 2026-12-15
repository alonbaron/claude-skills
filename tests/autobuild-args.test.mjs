#!/usr/bin/env node
// scripts/autobuild-args.mjs: flag parsing and the workflow args each session gets. Pure functions; no claude, no
// network; one fixture file, tests/fixtures/usage-log.tsv, read here.   node --test tests/autobuild-args.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { flowGate, gateProfile, isPressureStop, measureRuns, parseArgs, parseRunRow, parseUsage, pressureArgs, resumeCommand, sessionArgs, sessionContinues, usageEstimate, usageGate } from "../scripts/autobuild-args.mjs";

const cwd = resolve("/tmp/repo");

test("defaults are unchanged: 5 tasks, batch 1, no profile, config under the repo", () => {
  const a = parseArgs([], cwd);
  assert.equal(a.repo, cwd);
  assert.equal(a.tasks, 5);
  assert.equal(a.batch, 1);
  assert.equal(a.profile, null);
  assert.equal(a.configPath, join(cwd, ".claude", "build-loop.json"));
  assert.equal(a.maxCost, null);
  assert.equal(a.maxMinutes, null);
  assert.equal(parseArgs(["--task", "2.1", "--tasks", "9"], cwd).tasks, 1, "--task means one row");
  assert.equal(parseArgs(["--tasks", "x"], cwd).tasks, 5);
  assert.equal(parseArgs(["-h"], cwd).help, true);
});

test("--profile takes the five names and nothing else", () => {
  for (const p of ["auto", "engine", "mechanical", "docs", "fix"]) assert.equal(parseArgs(["--profile", p], cwd).profile, p);
  assert.match(parseArgs(["--profile", "light"], cwd).error, /--profile takes auto, engine, mechanical, docs, fix, got "light"/);
  assert.match(parseArgs(["--profile"], cwd).error, /got ""/);
});

test("--batch takes a whole number from 1 to 50", () => {
  assert.equal(parseArgs(["--batch", "3"], cwd).batch, 3);
  for (const bad of ["0", "2.5", "x", "51"]) assert.match(parseArgs(["--batch", bad], cwd).error, /--batch takes/);
});

test("cap errors keep their messages", () => {
  assert.equal(parseArgs(["--max-cost", "abc"], cwd).error, '--max-cost needs a number above 0, got "abc"');
  assert.equal(parseArgs(["--max-minutes", "40000"], cwd).error, '--max-minutes takes 0.01 to 35000, got "40000"');
  assert.equal(parseArgs(["--max-cost", "10"], cwd).maxCost, 10);
});

test("sessionArgs with no new flags is today's args: pluginRoot, config, maxTasks 1", () => {
  const config = { models: { build: "opus" } };
  assert.deepEqual(sessionArgs({ config, pluginRoot: "/p", rowsLeft: 5 }), { pluginRoot: "/p", models: { build: "opus" }, maxTasks: 1 });
  assert.deepEqual(sessionArgs({ config, pluginRoot: "/p", task: "2.1" }), { pluginRoot: "/p", models: { build: "opus" }, task: "2.1", maxTasks: 1 });
  assert.deepEqual(sessionArgs({ config, pluginRoot: "/p", dryRun: true }), { pluginRoot: "/p", models: { build: "opus" }, dryRun: true });
  assert.equal(sessionArgs({ config: { pluginRoot: "/mine" }, pluginRoot: "/p" }).pluginRoot, "/mine", "the config may name its own plugin root");
});

test("--profile beats the config's profile; rowProfiles passes through", () => {
  const config = { profile: "docs", rowProfiles: { "P7-18": "mechanical" } };
  const a = sessionArgs({ config, pluginRoot: "/p", profile: "fix" });
  assert.equal(a.profile, "fix");
  assert.deepEqual(a.rowProfiles, { "P7-18": "mechanical" });
  assert.equal(sessionArgs({ config, pluginRoot: "/p" }).profile, "docs");
});

test("--batch: several rows per session for light and auto, with engineAlone; engine stays one", () => {
  assert.deepEqual(sessionArgs({ pluginRoot: "/p", profile: "mechanical", batch: 3, rowsLeft: 5 }), { pluginRoot: "/p", profile: "mechanical", maxTasks: 3, engineAlone: true });
  assert.equal(sessionArgs({ pluginRoot: "/p", batch: 3, rowsLeft: 2 }).maxTasks, 2, "never more than the --tasks budget left");
  assert.equal(sessionArgs({ pluginRoot: "/p", batch: 3, rowsLeft: 5 }).engineAlone, true, "auto may meet an engine row");
  assert.deepEqual(sessionArgs({ pluginRoot: "/p", profile: "engine", batch: 3, rowsLeft: 5 }), { pluginRoot: "/p", profile: "engine", maxTasks: 1 });
  assert.equal(sessionArgs({ config: { profile: "engine" }, pluginRoot: "/p", batch: 3, rowsLeft: 5 }).maxTasks, 1);
  assert.equal(sessionArgs({ pluginRoot: "/p", profile: "docs", batch: 3, task: "1.1" }).maxTasks, 1, "--task is one row");
  assert.equal(sessionArgs({ pluginRoot: "/p", batch: 1, rowsLeft: 5 }).engineAlone, undefined);
});

test("which session endings let the run go on", () => {
  assert.ok(sessionContinues("reached maxTasks=1"));
  assert.ok(sessionContinues("engine row 1.2 left for its own session (its plan is committed; the next session resumes it)"));
  assert.ok(sessionContinues("engine row 1.2 ran alone in its session"));
  assert.ok(!sessionContinues("dirty tree: M a.ts"));
  assert.ok(!sessionContinues(null));
});

test("resumeCommand repeats the run's flags, quoting what needs it", () => {
  assert.equal(
    resumeCommand("C:/p/scripts/autobuild.mjs", ["--repo", "C:/my repo", "--profile", "mechanical", "--batch", "3"]),
    'node C:/p/scripts/autobuild.mjs --repo "C:/my repo" --profile mechanical --batch 3',
  );
});

// ---------- the usage gate ----------
// The fixture log is measured to the numbers the gate once held as fixed guesses: engine 25 (median of 20, 25, 30),
// mechanical 5, fix 5 (4 and 6), docs 2, batch review 29; the largest single delta is 30, an engine run.
const LOG = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", "usage-log.tsv"), "utf8");
const M = measureRuns(LOG);
const READING = (pct) => `5-hour window: ${pct}% used, resets 15:40 Asia/Jerusalem (Tue 15 Dec), in 2h01m\nweekly: 41% used, resets Fri 18 Dec 09:00 Asia/Jerusalem\n`;

test("--usage-cmd takes a command; without the flag there is none", () => {
  assert.equal(parseArgs([], cwd).usageCmd, "");
  assert.equal(parseArgs(["--usage-cmd", "python3 usage-check.py"], cwd).usageCmd, "python3 usage-check.py");
  assert.match(parseArgs(["--usage-cmd"], cwd).error, /--usage-cmd needs a command/);
  assert.match(parseArgs(["--usage-cmd", "--tasks", "2"], cwd).error, /--usage-cmd needs a command/);
});

test("--usage-log takes a file, resolved against the cwd; without the flag there is none", () => {
  assert.equal(parseArgs([], cwd).usageLog, "");
  assert.equal(parseArgs(["--usage-log", "logs/task-log.tsv"], cwd).usageLog, join(cwd, "logs", "task-log.tsv"));
  assert.match(parseArgs(["--usage-log"], cwd).error, /--usage-log needs a file/);
  assert.match(parseArgs(["--usage-log", "--tasks", "2"], cwd).error, /--usage-log needs a file/);
});

test("measureRuns: the median window delta per profile, ignoring rows with no reading, killed runs and resets", () => {
  assert.deepEqual(M.byProfile, {
    engine: { value: 25, runs: 3 },
    mechanical: { value: 5, runs: 1 },
    fix: { value: 5, runs: 2 },
    docs: { value: 2, runs: 1 },
    batchReview: { value: 29, runs: 1 },
  });
  assert.deepEqual(M.largest, { value: 30, profile: "engine" });
  assert.equal(M.runs, 8);
  const row = (cols) => parseRunRow(cols.join("\t"));
  const base = ["x", "2026-12-15 10:00:00", "60s", "5h:10%->16%", "cost_usd:1", "exit:0", "mode:autobuild", "engine(auto)"];
  assert.deepEqual(row(base), { name: "x", profile: "engine", delta: 6 });
  assert.equal(row(base.with(3, "5h:62%->7%")), null, "a window reset between the readings");
  assert.equal(row(base.with(3, "5h:39%->?")), null, "no reading after");
  assert.equal(row(base.with(5, "exit:killed")), null);
  assert.equal(row(base.with(5, "exit:143")), null);
  assert.equal(row(base.with(7, "setup")), null);
  assert.equal(row(base.slice(0, 7)), null, "a row from before the profile column");
  assert.deepEqual(row(base.with(6, "mode:batch-review").with(7, "review")), { name: "x", profile: "batchReview", delta: 6 });
  assert.deepEqual(measureRuns(""), { byProfile: {}, largest: null, runs: 0 });
});

test("parseUsage reads the 5-hour line of usage-check.py, and the harness probe line", () => {
  assert.deepEqual(parseUsage(READING(36)), { used: 36, resets: "15:40 Asia/Jerusalem (Tue 15 Dec), in 2h01m" });
  assert.deepEqual(parseUsage("window 36.5%, resets 12/15/2026, 3:40:00 PM, weekly 12%, source api"), { used: 36.5, resets: "12/15/2026, 3:40:00 PM" });
  assert.equal(parseUsage("usage check failed: URLError"), null);
  assert.equal(parseUsage("window unknown, resets unknown, weekly unknown, source unavailable"), null);
  assert.equal(parseUsage(""), null);
});

test("the gate prices a session by its profile: engine when auto or unknown, rows and a batch review for a light batch", () => {
  assert.equal(gateProfile({}), "engine");
  assert.equal(gateProfile({ profile: "auto" }), "engine");
  assert.equal(gateProfile({ profile: "mechanical" }), "mechanical");
  assert.equal(gateProfile({ config: { profile: "docs" } }), "docs");
  assert.equal(gateProfile({ config: { profile: "docs" }, profile: "fix" }), "fix", "--profile beats the config");
  assert.equal(gateProfile({ config: { rowProfiles: { "P7-18": "docs" } }, profile: "engine", task: "P7-18" }), "docs", "the named row's own profile");
  assert.equal(gateProfile({ config: { rowProfiles: { "P7-18": "docs" } }, task: "NTF-01" }), "engine");
  assert.deepEqual(["engine", "mechanical", "fix", "docs", "nonsense"].map((p) => usageEstimate(p, 1, M).estimate), [25, 5, 5, 2, 25]);
  assert.equal(usageEstimate("mechanical", 3, M).estimate, 3 * 5 + 29);
  assert.equal(usageEstimate("engine", 3, M).estimate, 25, "an engine row is built alone");
  assert.equal(usageEstimate("fix", 1, M).source, "the median of 2 measured fix runs");
});

test("a profile with no measured run takes the largest measured delta; with no log there is no estimate", () => {
  const engineOnly = measureRuns(LOG.split("\n").filter((l) => /engine\(/.test(l)).join("\n"));
  const e = usageEstimate("docs", 1, engineOnly);
  assert.deepEqual(e, { estimate: 30, source: "no measured docs run, so the largest measured delta of any profile (30%, measured on profile engine)" });
  let g = usageGate(READING(70), "docs", 1, engineOnly);
  assert.deepEqual([g.verdict, g.estimate], ["ok", 30]);
  assert.match(g.message, /is measured at 30% \(no measured docs run, so the largest measured delta/);
  assert.equal(usageGate(READING(71), "docs", 1, engineOnly).verdict, "wait");
  // No log, or a log with no measured run: the reading alone decides, and the line says no measurement exists.
  for (const none of [null, measureRuns("")]) {
    assert.deepEqual(usageEstimate("engine", 1, none), { estimate: null, source: "no measured run in the usage log" });
    g = usageGate(READING(99), "engine", 1, none);
    assert.deepEqual([g.verdict, g.estimate], ["ok", null]);
    assert.match(g.message, /no measurement exists for a session of profile engine \(no measured run in the usage log\), so only the current reading counts \(99 < 100\)/);
    assert.equal(usageGate(READING(100), "engine", 1, none).verdict, "wait");
    assert.equal(flowGate(READING(99), { measured: none }).pressure, null, "no pressure without a measurement");
  }
});

test("usageGate: a session starts only if used% + estimate <= 100", () => {
  let g = usageGate(READING(75), "engine", 1, M);
  assert.equal(g.verdict, "ok", "75 + 25 is exactly 100");
  assert.deepEqual([g.used, g.estimate], [75, 25]);
  g = usageGate(READING(76), "engine", 1, M);
  assert.equal(g.verdict, "wait");
  assert.match(g.message, /the 5-hour window is at 76% and a session of profile engine is measured at 25% \(the median of 3 measured engine runs\) \(76 \+ 25 > 100\); it resets 15:40 Asia\/Jerusalem/);
  assert.equal(usageGate(READING(76), "mechanical", 1, M).verdict, "ok");
  assert.equal(usageGate(READING(96), "mechanical", 1, M).verdict, "wait");
  assert.equal(usageGate(READING(98), "docs", 1, M).verdict, "ok");
  assert.equal(usageGate(READING(60), "mechanical", 3, M).verdict, "wait", "60 + 15 + 29 > 100");
  g = usageGate("usage check failed: timeout", "engine", 1, M);
  assert.deepEqual([g.verdict, g.used, g.estimate], ["unknown", null, 25]);
});

// ---------- the flow picker at the gate ----------
test("flowGate: with room for a loop session, or with a profile named, it is the gate as before", () => {
  assert.deepEqual(flowGate(READING(75), { measured: M }), { ...usageGate(READING(75), "engine", 1, M), pressure: null });
  assert.deepEqual(flowGate(READING(76), { profile: "engine", measured: M }), { ...usageGate(READING(76), "engine", 1, M), pressure: null }, "--profile engine asked for the loop: no leaning");
  assert.deepEqual(flowGate(READING(96), { profile: "mechanical", measured: M }), { ...usageGate(READING(96), "mechanical", 1, M), pressure: null });
  assert.deepEqual(flowGate(READING(76), { config: { rowProfiles: { "NTF-01": "engine" } }, task: "NTF-01", measured: M }).verdict, "wait");
  assert.equal(flowGate(READING(60), { rows: 3, profile: "mechanical", measured: M }).verdict, "wait", "60 + 15 + 29 > 100");
  assert.deepEqual([flowGate("usage check failed", { measured: M }).verdict, flowGate("usage check failed", { measured: M }).pressure], ["unknown", null]);
});

test("flowGate: usage pressure leans a row with no label light, and a loop session still never starts over the limit", () => {
  let g = flowGate(READING(80), { measured: M });
  assert.equal(g.verdict, "ok");
  assert.equal(g.pressure, "the 5-hour window is at 80%: a loop session (25%) does not fit, a light one (5%) does");
  assert.deepEqual([g.used, g.estimate], [80, 5]);
  assert.equal(g.message, `usage gate: ${g.pressure} (80 + 5 <= 100). Usage pressure: a row with no flow label runs light, a loop row is not started; the window resets 15:40 Asia/Jerusalem (Tue 15 Dec), in 2h01m`);
  assert.equal(flowGate(READING(80), { profile: "auto", config: { profile: "auto" }, task: "NTF-03", measured: M }).pressure, g.pressure, "auto, and a named row with no label");
  // Not even a light session fits: wait, as before.
  g = flowGate(READING(96), { measured: M });
  assert.deepEqual([g.verdict, g.pressure, g.estimate], ["wait", null, 25]);
});

test("flowGate: a label beats usage pressure both ways", () => {
  // Labeled loop at 80%: no leaning, the session does not start.
  let g = flowGate(READING(80), { task: "NTF-04", label: "loop", measured: M });
  assert.deepEqual([g.verdict, g.pressure], ["wait", null]);
  assert.match(g.message, /a session of profile engine is measured at 25% \(the median of 3 measured engine runs\) \(80 \+ 25 > 100\).*; row NTF-04 is labeled loop$/);
  assert.equal(flowGate(READING(60), { task: "NTF-04", label: "loop", measured: M }).verdict, "ok");
  // Labeled light: priced as light, with no pressure flag, also where a loop session would have fitted.
  g = flowGate(READING(80), { task: "NTF-03", label: "light", measured: M });
  assert.deepEqual([g.verdict, g.pressure, g.estimate], ["ok", null, 5]);
  assert.match(g.message, /; row NTF-03 is labeled light$/);
  assert.equal(flowGate(READING(96), { task: "NTF-03", label: "light", measured: M }).verdict, "wait");
  // A rowProfiles entry or --profile still beats the label, as in the loop.
  assert.equal(flowGate(READING(80), { task: "NTF-03", label: "light", profile: "engine", measured: M }).verdict, "wait");
});

test("a session under usage pressure builds one row and carries the reason; its loop-row stop ends the run", () => {
  const args = sessionArgs({ pluginRoot: "/p", batch: 3, rowsLeft: 5 });
  assert.deepEqual(pressureArgs(args, "window at 80%"), { pluginRoot: "/p", maxTasks: 1, usagePressure: "window at 80%" });
  assert.deepEqual(pressureArgs(sessionArgs({ pluginRoot: "/p", task: "NTF-03" }), "w"), { pluginRoot: "/p", task: "NTF-03", maxTasks: 1, usagePressure: "w" });
  const stop = "usage pressure: loop row NTF-04 not started (the 5-hour window is at 80%: ...); its plan is committed and the next run resumes it";
  assert.ok(isPressureStop(stop));
  assert.ok(!sessionContinues(stop), "the run does not go on to another session");
  assert.ok(!isPressureStop("reached maxTasks=1") && !isPressureStop(null));
});

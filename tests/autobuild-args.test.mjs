#!/usr/bin/env node
// scripts/autobuild-args.mjs: flag parsing and the workflow args each session gets. Pure functions; no claude, no
// network, no files.   node --test tests/autobuild-args.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { parseArgs, resumeCommand, sessionArgs, sessionContinues } from "../scripts/autobuild-args.mjs";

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

#!/usr/bin/env node
// Task profiles in workflows/build-loop.js, driven the way the harness runs it (../harness/src/loop.ts): the source
// with "export " stripped from "const meta", wrapped in an AsyncFunction that gets agent, parallel, log, args and
// budget. The agent is a fake that answers each stage from a script and records every call. No Claude, no network.
//   node --test tests/build-loop-profiles.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "workflows", "build-loop.js"), "utf8").replace(/^export (const meta\b)/m, "$1");
const AsyncFunction = (async () => {}).constructor;

const ROW = (task) => `| 1.1 | ${task} | [SoT 3](SOURCE_OF_TRUTH.md#3) / docs/architecture/02-data.md | [ ] | feat/x |`;
const stageOf = (label) => String(label).split(":")[0];

// answers: {stage: value | (prompt, options, calls) => value}; plan answers once with a picked row, then stops.
function fakeRun(args, answers = {}) {
  const calls = [];
  const logs = [];
  let plans = 0;
  const defaults = {
    plan: () =>
      plans++ === 0
        ? { taskId: "1.1", taskRow: ROW("Add the onboarding email template"), branch: "feat/x", baseCommit: "abc1234", docsToRead: [], leftForThisTask: [], commands: { test: "npm test" }, resuming: false, stopReason: null, staleBlocked: null, ...(answers.planRow || {}) }
        : { taskId: null, stopReason: "nothing eligible", staleBlocked: null, resuming: false },
    scout: { files: [], tests: [], docSections: [] },
    spec: { specPath: ".build-loop/1.1/spec.md", unverifiedApis: [], verifyCommands: ["npm test"], stopReason: null },
    build: { ok: true, commits: ["a1"], testsPassed: true, lintPassed: true, deviations: [], blockedReason: null },
    measure: { filesChanged: 1, linesChanged: 5, docsOnly: false, touchesTrustBoundary: false, trustPaths: [], ddlFiles: [] },
    refute: { verdict: "pass", testsRan: true, blocking: [], advisory: [] },
    review: { verdict: "fail", blocking: [{ taskId: "1.1", file: "src/a.ts", line: 3, issue: "wrong label", fix: "use the doc's label" }], advisory: [] },
    fix: { fixed: ["src/a.ts:3"], notFixed: [], commits: ["b2"], testsPassed: true },
    close: { ok: true, commit: "def5678" },
  };
  const agent = async (prompt, options) => {
    const stage = stageOf(options.label);
    calls.push({ stage, prompt, ...options });
    const a = stage in answers ? answers[stage] : defaults[stage];
    return typeof a === "function" ? a(prompt, options, calls) : structuredClone(a);
  };
  const parallel = (fns) => Promise.all(fns.map((fn) => fn()));
  const budget = { total: 0, remaining: () => Number.POSITIVE_INFINITY };
  const run = new AsyncFunction("agent", "parallel", "log", "args", "budget", source);
  return run(agent, parallel, (t) => logs.push(t), args, budget).then((result) => ({ result, calls, logs }));
}
const stages = (calls) => calls.map((c) => c.stage);
const call = (calls, stage) => calls.find((c) => c.stage === stage);
const body = (prompt) => prompt.slice(prompt.indexOf("\n\nStage: ")); // the stage text, without the shared prefix

// ---------- the classifier ----------
test("classifyRow: auto picks by the Task cell", async () => {
  const rows = {
    "Flyway migration that inserts the discharge-letter template": "mechanical",
    "Seed migration for the lookup data of wards": "mechanical",
    "Flyway migration to add column discharge_date to admissions": "engine",
    "Migration: create table audit_log": "engine",
    "Add a migration for admissions": "engine",
    "Rotate the auth token on login": "engine",
    "New endpoint for patient export": "engine",
    "Add CORS headers": "engine",
    "Upgrade Spring Boot to 3.4": "engine",
    "Fix typo in README": "docs",
    "Update the docs wording on onboarding": "docs",
    "Fix the regression in the date picker": "fix",
    "Failing test in the ward summary": "fix",
    "Change the placeholder text on the intake form": "mechanical",
    "Rework the scheduling algorithm": "engine",
    // Rows that once classified as mechanical or fix but belong on engine.
    "Flyway migration that inserts defaults and alters the users table": "engine",
    "Data-only migration: update existing rows and add NOT NULL to email": "engine",
    "Add phone column and label to the settings form": "engine",
    "Add OAuth provider settings": "engine",
    "Show JWT expiry message": "engine",
    "Add billing settings page": "engine",
    "Add CSRF field to the form": "engine",
    "Add signup form": "engine",
    "Fix the payment webhook crash": "engine",
    "Fix the upload handler crash": "engine",
  };
  const { result } = await fakeRun({ dryRun: true, classify: Object.keys(rows).map(ROW) });
  for (const c of result.classified) {
    const task = c.row.split("|")[2].trim();
    assert.equal(c.profile, rows[task], `${task} -> ${c.profile} (${c.why})`);
  }
});

test("an explicit profile beats auto, and rowProfiles beats the profile option", async () => {
  const risky = ROW("Rotate the auth token on login");
  let r = await fakeRun({ profile: "docs" }, { planRow: { taskRow: risky } });
  assert.equal(r.result.tasks[0].profile, "docs");
  assert.equal(call(r.calls, "build").model, "sonnet");
  assert.equal(call(r.calls, "build").effort, "low");
  r = await fakeRun({ profile: "docs", rowProfiles: { "1.1": "mechanical" } }, { planRow: { taskRow: risky } });
  assert.equal(r.result.tasks[0].profile, "mechanical");
  r = await fakeRun({}, { planRow: { taskRow: risky } });
  assert.equal(r.result.tasks[0].profile, "engine");
  assert.match(r.result.tasks[0].profileReason, /^auth word/);
});

// ---------- engine stays today's pipeline ----------
const TODAY_MODELS = { plan: "fable", scout: "haiku", spec: "fable", research: "sonnet", build: "opus", measure: "haiku", refute: "sonnet", invariants: "opus", critic: "opus", arbiter: "fable", fix: "opus", close: "sonnet" };
const TODAY_EFFORTS = { plan: "high", scout: "low", spec: "high", research: "medium", build: "medium", measure: "low", refute: "medium", invariants: "high", critic: "high", arbiter: "high", fix: "high", close: "low" };

test("engine's stage table equals the expected literals (the loop before profiles, with build moved to opus)", async () => {
  const { result } = await fakeRun({ dryRun: true });
  assert.deepEqual(result.models, TODAY_MODELS);
  assert.deepEqual(result.efforts, TODAY_EFFORTS);
  assert.deepEqual(result.profiles.models.engine, TODAY_MODELS);
});

test("an engine run calls every stage on today's model and effort", async () => {
  let refuteRound = 0;
  const { calls, result } = await fakeRun(
    { profile: "engine" },
    {
      spec: { specPath: ".build-loop/1.1/spec.md", unverifiedApis: ["lib.x"], verifyCommands: ["npm test"], stopReason: null },
      research: { researchPath: ".build-loop/1.1/research.md", unverifiedRemaining: [] },
      // round 1: one cited finding (fixer disputes it); round 2: it comes back and the arbiter rules; round 3 passes.
      refute: (p, o) => {
        const r = Number(/:r(\d+)$/.exec(o.label)[1]);
        refuteRound = Math.max(refuteRound, r);
        const blocks = r <= 2 && o.label.startsWith("refute:correctness");
        return { verdict: blocks ? "fail" : "pass", testsRan: true, blocking: blocks ? [{ file: "a.ts", line: 1, issue: "bug", fix: "fix it" }] : [], advisory: [] };
      },
      fix: () => ({ fixed: [], notFixed: [{ key: "a.ts:1", reason: "not a bug" }], commits: [] }),
      arbiter: { rulings: [{ key: "a.ts:1", ruling: "dismissed", reason: "fine" }] },
      measure: { filesChanged: 4, linesChanged: 80, docsOnly: false, touchesTrustBoundary: true, trustPaths: ["src/auth.ts"] },
    },
  );
  assert.equal(result.tasks[0].status, "[FINISHED - PENDING MERGE]");
  const seen = new Set();
  for (const c of calls) {
    const key = c.stage === "refute" ? c.label.split(":")[1] : c.stage;
    const tier = ["correctness", "acceptance", "security", "adversary"].includes(key) ? "refute" : key;
    assert.equal(c.model, TODAY_MODELS[tier], `${c.label} model`);
    assert.equal(c.effort, TODAY_EFFORTS[tier], `${c.label} effort`);
    seen.add(tier);
  }
  for (const s of Object.keys(TODAY_MODELS)) assert.ok(seen.has(s), `stage ${s} ran`);
  assert.ok(!stages(calls).includes("review"), "no batch review for engine rows");
});

// ---------- light profiles ----------
test("mechanical: opus/medium build, no spec, no per-row refute, one batch review at opus/high and one fix stage", async () => {
  const { calls, result } = await fakeRun({ maxTasks: 3 });
  assert.equal(result.tasks[0].profile, "mechanical");
  assert.deepEqual(stages(calls), ["plan", "build", "measure", "close", "plan", "review", "fix"]);
  const build = call(calls, "build");
  assert.equal(build.model, "opus");
  assert.equal(build.effort, "medium");
  assert.deepEqual([call(calls, "measure").model, call(calls, "measure").effort], ["haiku", "low"]);
  assert.deepEqual([call(calls, "close").model, call(calls, "close").effort], ["haiku", "low"]);
  const review = call(calls, "review");
  assert.deepEqual([review.model, review.effort, review.label], ["opus", "high", "review:batch"]);
  assert.match(review.prompt, /git diff abc1234\.\.def5678/);
  const fix = call(calls, "fix");
  assert.deepEqual([fix.model, fix.effort], ["sonnet", "medium"]);
  assert.match(fix.prompt, /affected-tests\.mjs/);
  assert.equal(result.batch.rows[0], "1.1");
  assert.equal(result.batch.fix.testsPassed, true);
  // light close: a one-line note, no handoff entry, no patterns
  const close = call(calls, "close");
  assert.match(close.prompt, /No docs\/handoff\.md entry, no reusable patterns/);
  assert.doesNotMatch(body(close.prompt), /## Reusable patterns/);
});

test("the batch review also runs when the loop stops early after a light row", async () => {
  const { calls, result } = await fakeRun({ maxTasks: 3 }, { plan: (p, o, c) => (c.filter((x) => x.stage === "plan").length === 1 ? { taskId: "1.1", taskRow: ROW("Change the button label text"), branch: "feat/x", baseCommit: "abc1234", docsToRead: [], leftForThisTask: [], commands: { test: "npm test" }, resuming: false, stopReason: null, staleBlocked: null } : null) });
  assert.equal(result.stoppedBecause, "planner returned nothing");
  assert.ok(stages(calls).includes("review"));
});

test("batchReview false skips the batch review", async () => {
  const { calls, result } = await fakeRun({ batchReview: false });
  assert.ok(!stages(calls).includes("review"));
  assert.equal(result.batch, undefined);
});

test("docs and fix profiles run on sonnet", async () => {
  let r = await fakeRun({}, { planRow: { taskRow: ROW("Fix typo in README") } });
  assert.equal(r.result.tasks[0].profile, "docs");
  assert.deepEqual(stages(r.calls), ["plan", "build", "measure", "close", "plan"]);
  assert.deepEqual([call(r.calls, "build").model, call(r.calls, "build").effort], ["sonnet", "low"]);
  assert.doesNotMatch(call(r.calls, "build").prompt, /affected-tests\.mjs --base/);

  r = await fakeRun({}, { planRow: { taskRow: ROW("Fix the regression in the date picker") }, review: { verdict: "pass", blocking: [], advisory: [] } });
  assert.equal(r.result.tasks[0].profile, "fix");
  assert.deepEqual(stages(r.calls), ["plan", "build", "measure", "review", "close", "plan"]);
  assert.deepEqual([call(r.calls, "measure").model, call(r.calls, "measure").effort], ["haiku", "low"]);
  assert.deepEqual([call(r.calls, "build").model, call(r.calls, "build").effort], ["sonnet", "medium"]);
  assert.match(call(r.calls, "build").prompt, /write or locate a test that reproduces the defect/);
  assert.deepEqual([call(r.calls, "review").model, call(r.calls, "review").effort], ["sonnet", "medium"]);
  assert.deepEqual([call(r.calls, "close").model, call(r.calls, "close").effort], ["haiku", "low"]);
});

test("a fix row whose reviewer blocks gets one fix stage on sonnet/medium", async () => {
  const r = await fakeRun({}, { planRow: { taskRow: ROW("Fix the crash on empty input") } });
  assert.deepEqual(stages(r.calls), ["plan", "build", "measure", "review", "fix", "close", "plan"]);
  assert.deepEqual([call(r.calls, "fix").model, call(r.calls, "fix").effort], ["sonnet", "medium"]);
  assert.equal(r.result.tasks[0].status, "[FINISHED - PENDING MERGE]");
});

test("a fix row whose diff reaches a trust boundary or DDL gets the engine lenses, not the one reviewer", async () => {
  for (const measure of [
    { filesChanged: 1, linesChanged: 9, docsOnly: false, touchesTrustBoundary: true, trustPaths: ["src/payments/webhook.ts"], ddlFiles: [] },
    { filesChanged: 1, linesChanged: 9, docsOnly: false, touchesTrustBoundary: false, trustPaths: [], ddlFiles: ["db/migration/V9__fix.sql"] },
  ]) {
    const r = await fakeRun({}, { planRow: { taskRow: ROW("Fix the crash on empty input") }, measure });
    assert.equal(r.result.tasks[0].profile, "fix");
    assert.ok(!stages(r.calls).includes("review"), "no light reviewer");
    const lenses = r.calls.filter((c) => c.stage === "refute").map((c) => c.label.split(":")[1]);
    assert.ok(lenses.includes("correctness") && lenses.includes("invariants"), lenses.join(","));
  }
});

test("models and efforts overrides: nested per profile, flat keys for engine", async () => {
  const args = { models: { build: "haiku", mechanical: { build: "sonnet" } }, efforts: { plan: "low", mechanical: { build: "high" } } };
  const dry = await fakeRun({ ...args, dryRun: true });
  assert.equal(dry.result.models.build, "haiku");
  assert.equal(dry.result.efforts.plan, "low");
  assert.equal(dry.result.profiles.models.mechanical.plan, "sonnet", "flat keys do not leak into light profiles");
  const r = await fakeRun({ ...args, batchReview: false });
  assert.deepEqual([call(r.calls, "build").model, call(r.calls, "build").effort], ["sonnet", "high"]);
  assert.deepEqual([call(r.calls, "plan").model, call(r.calls, "plan").effort], ["sonnet", "low"], "auto plans on the auto tier; flat keys are engine's");
});

test("plan tier: auto plans on sonnet/low, an explicit engine keeps fable/high, models.auto overrides", async () => {
  let r = await fakeRun({ batchReview: false });
  assert.deepEqual([call(r.calls, "plan").model, call(r.calls, "plan").effort], ["sonnet", "low"]);
  r = await fakeRun({ profile: "engine" });
  assert.deepEqual([call(r.calls, "plan").model, call(r.calls, "plan").effort], ["fable", "high"]);
  r = await fakeRun({ batchReview: false, models: { auto: { plan: "opus" } }, efforts: { auto: { plan: "medium" } } });
  assert.deepEqual([call(r.calls, "plan").model, call(r.calls, "plan").effort], ["opus", "medium"]);
  r = await fakeRun({ batchReview: false, models: { plan: "opus", build: "haiku" }, efforts: { plan: "high" } });
  assert.deepEqual([call(r.calls, "plan").model, call(r.calls, "plan").effort], ["opus", "high"], "flat plan keys reach the auto tier");
  assert.equal(call(r.calls, "build").model, "opus", "other flat keys stay engine-only");
  r = await fakeRun({ batchReview: false, models: { plan: "opus", auto: { plan: "haiku" } } });
  assert.equal(call(r.calls, "plan").model, "haiku", "a nested auto key beats the flat one");
  r = await fakeRun({ batchReview: false, task: "1.1", rowProfiles: { "1.1": "docs" } });
  assert.deepEqual([call(r.calls, "plan").model, call(r.calls, "plan").effort], ["sonnet", "low"], "a rowProfiles entry for --task plans on that profile");
});

test("batch findings the fix leaves open become Left for batch-review notes from one close stage", async () => {
  const { calls, result } = await fakeRun(
    { maxTasks: 3 },
    { fix: { fixed: [], notFixed: [{ key: "src/a.ts:3", reason: "needs a product decision" }], commits: [], testsPassed: true } },
  );
  assert.deepEqual(stages(calls), ["plan", "build", "measure", "close", "plan", "review", "fix", "close"]);
  const notes = calls[calls.length - 1];
  assert.equal(notes.label, "close:batch");
  assert.match(notes.prompt, /\n\nStage: close\./, "the guard lets only plan and close edit TODO_WORKFLOW.md");
  assert.match(notes.prompt, /Left for batch-review/);
  assert.match(notes.prompt, /1\.1 on feat\/x: src\/a\.ts:3 wrong label \(not fixed: needs a product decision\)/);
  assert.match(notes.prompt, /Build-Loop-Stage: <id> batch-notes/);
  assert.deepEqual([notes.model, notes.effort], ["haiku", "low"]);
  assert.deepEqual(result.batch.leftForBatchReview, { "1.1": ["src/a.ts:3 wrong label (not fixed: needs a product decision)"] });
  assert.equal(result.batch.notes.ok, true);

  const nothing = await fakeRun({ maxTasks: 3 }, { fix: null });
  assert.equal(stages(nothing.calls).at(-1), "close");
  assert.match(nothing.result.batch.leftForBatchReview["1.1"][0], /the batch fix returned nothing/);
  const red = await fakeRun({ maxTasks: 3 }, { fix: { fixed: ["src/a.ts:3"], notFixed: [], commits: ["b2"], testsPassed: false } });
  assert.deepEqual(red.result.batch.leftForBatchReview, { "1.1": ["affected tests failed after the batch fix"] });
  // A fix stage that names the finding under neither fixed nor notFixed has not fixed it.
  const silent = await fakeRun({ maxTasks: 3 }, { fix: { fixed: [], notFixed: [], commits: [], testsPassed: true } });
  assert.deepEqual(silent.result.batch.leftForBatchReview, { "1.1": ["src/a.ts:3 wrong label (the fix stage did not report it fixed)"] });
  assert.equal(stages(silent.calls).at(-1), "close");
});

test("a fix row whose fix stage reports nothing about a blocking finding closes BLOCKED", async () => {
  const r = await fakeRun({}, { planRow: { taskRow: ROW("Fix the crash on empty input") }, fix: { fixed: [], notFixed: [], commits: [], testsPassed: true } });
  assert.equal(r.result.tasks[0].status, "[BLOCKED]");
  assert.match(call(r.calls, "close").prompt, /src\/a\.ts:3: the fix stage did not report it fixed/);
});

test("engineAlone: an engine row is left for its own session, and a session ends after one", async () => {
  const engineRow = { taskId: "1.2", taskRow: ROW("Rework the scheduling algorithm"), branch: "feat/y", baseCommit: "abc9999", docsToRead: [], leftForThisTask: [], commands: { test: "npm test" }, resuming: false, stopReason: null, staleBlocked: null };
  let plans = 0;
  const later = await fakeRun({ maxTasks: 3, engineAlone: true }, { plan: () => (plans++ === 0 ? { ...engineRow, taskId: "1.1", taskRow: ROW("Change the button label text"), branch: "feat/x", baseCommit: "abc1234" } : engineRow) });
  assert.match(later.result.stoppedBecause, /^engine row 1\.2 left for its own session/);
  assert.deepEqual(stages(later.calls), ["plan", "build", "measure", "close", "plan", "review", "fix"]);
  const first = await fakeRun({ maxTasks: 3, engineAlone: true }, { plan: () => engineRow });
  assert.equal(first.result.stoppedBecause, "engine row 1.2 ran alone in its session");
  assert.equal(stages(first.calls).filter((s) => s === "plan").length, 1);
  const off = await fakeRun({ maxTasks: 1, engineAlone: true }, { plan: () => engineRow });
  assert.equal(off.result.stoppedBecause, "reached maxTasks=1");
});

test("engineAlone: a light row escalated after another row is recorded and left for its own session", async () => {
  const second = { taskId: "1.2", taskRow: ROW("Change the button label text"), branch: "feat/y", baseCommit: "abc9999", docsToRead: [], leftForThisTask: [], commands: { test: "npm test" }, resuming: false, stopReason: null, staleBlocked: null };
  let plans = 0;
  let builds = 0;
  const { calls, result } = await fakeRun(
    { maxTasks: 3, engineAlone: true },
    {
      plan: () => (plans++ === 0 ? { ...second, taskId: "1.1", branch: "feat/x", baseCommit: "abc1234" } : second),
      build: () =>
        builds++ === 0
          ? { ok: true, commits: ["a1"], testsPassed: true, lintPassed: true, deviations: [], blockedReason: null }
          : { ok: false, escalate: true, escalateReason: "needs a new column", commits: [], testsPassed: false, lintPassed: false, deviations: [], blockedReason: null },
      escalate: { ok: true, pushError: null },
    },
  );
  assert.match(result.stoppedBecause, /^engine row 1\.2 left for its own session \(escalated: needs a new column; recorded in its state file\)/);
  assert.ok(!stages(calls).includes("scout") && !stages(calls).includes("spec"), "no engine stage ran in this session");
  const e = call(calls, "escalate");
  assert.match(e.prompt, /set taskId "1\.2", profile "engine".*escalated "needs a new column"/);
  assert.match(e.prompt, /Build-Loop-Stage: 1\.2 escalate/);
  assert.deepEqual([e.model, e.effort], ["haiku", "low"]);
  assert.deepEqual(result.batch.rows, ["1.1"], "the batch review still covers the row that finished");
});

test("escalate:true reruns the row as engine, keeping the plan", async () => {
  let builds = 0;
  const { calls, result, logs } = await fakeRun(
    {},
    {
      build: () =>
        builds++ === 0
          ? { ok: false, escalate: true, escalateReason: "needs a new column", commits: [], testsPassed: false, lintPassed: false, deviations: [], blockedReason: null }
          : { ok: true, commits: ["a1"], testsPassed: true, lintPassed: true, deviations: [], blockedReason: null },
    },
  );
  assert.deepEqual(stages(calls).slice(0, 5), ["plan", "build", "scout", "spec", "build"]);
  assert.equal(stages(calls).filter((s) => s === "plan").length, 2, "one plan for the row, one that stops the run");
  const engineBuild = calls.filter((c) => c.stage === "build")[1];
  assert.deepEqual([engineBuild.model, engineBuild.effort], ["opus", "medium"]);
  assert.match(call(calls, "scout").prompt, /escalated "needs a new column"/);
  assert.equal(result.tasks[0].profile, "engine");
  assert.equal(result.tasks[0].escalated, "needs a new column");
  assert.ok(!stages(calls).includes("review"));
  assert.ok(logs.some((l) => /escalated 1\.1 to engine/.test(l)));
});

test("DDL or a trust-boundary path in a light diff triggers the full engine review at once", async () => {
  const { calls, result } = await fakeRun({}, { measure: { filesChanged: 2, linesChanged: 12, docsOnly: false, touchesTrustBoundary: false, trustPaths: [], ddlFiles: ["src/main/resources/db/migration/V3__t.sql"] } });
  const lenses = calls.filter((c) => c.stage === "refute").map((c) => c.label.split(":")[1]);
  assert.deepEqual(lenses.sort(), ["acceptance", "correctness", "critic", "invariants"]);
  assert.match(call(calls, "refute").prompt, /no spec\.md/);
  assert.ok(!stages(calls).includes("review"), "a fully reviewed row is not in the batch");
  assert.equal(result.tasks[0].status, "[FINISHED - PENDING MERGE]");
  assert.equal(call(calls, "close").model, "haiku", "the row still closes as a light row");
});

test("the light build prompt names affected-tests.mjs and drops the no-test-filter rule; engine keeps it", async () => {
  const light = await fakeRun({ batchReview: false, pluginRoot: "C:/plugins/alon-skills/" });
  const lb = call(light.calls, "build").prompt;
  assert.doesNotMatch(lb, /a test filter/);
  assert.match(lb, /node "C:\/plugins\/alon-skills\/scripts\/affected-tests\.mjs" --base abc1234/);
  assert.match(lb, /Exit 3 \(no narrow scope\): run the full test command once: npm test/);
  assert.match(lb, /return escalate true/);
  assert.match(lb, /Do not write handoff entries or reusable patterns/);
  assert.doesNotMatch(body(lb), /spec\.md/);
  const noRoot = await fakeRun({ batchReview: false });
  assert.match(call(noRoot.calls, "build").prompt, /alon-skills\/\*\/ that holds scripts\/affected-tests\.mjs/);
  const engine = await fakeRun({ profile: "engine" });
  assert.match(call(engine.calls, "build").prompt, /Never invent a package manager, a test filter, or a script name/);
});

// ---------- checkpoints and resume ----------
test("stage prompts carry the Build-Loop-Stage trailer and the push step", async () => {
  const { calls } = await fakeRun({ profile: "engine" });
  for (const s of ["scout", "spec", "build", "measure", "close"]) {
    const prompt = call(calls, s).prompt;
    assert.match(prompt, new RegExp(`-m "Build-Loop-Stage: 1\\.1 ${s}"`), `${s} trailer`);
    assert.match(prompt, /git push -u origin feat\/x" \(never --force/, `${s} push`);
  }
  assert.match(call(calls, "plan").prompt, /-m "Build-Loop-Stage: <id> plan"/);
  assert.match(call(calls, "plan").prompt, /\.build-loop\/<id>\.json/);
  assert.match(call(calls, "close").prompt, /git rm -r -q --ignore-unmatch \.build-loop\/1\.1\.json \.build-loop\/1\.1/);
  const quiet = await fakeRun({ profile: "engine", pushEachStage: false });
  assert.doesNotMatch(call(quiet.calls, "build").prompt, /git push/);
  assert.match(call(quiet.calls, "build").prompt, /Do not push\./);
});

test("resume skips the stages the state records: engine never re-asks plan, scout, spec or build", async () => {
  const { calls, result } = await fakeRun(
    {},
    {
      planRow: {
        resuming: true,
        completedStages: ["plan", "scout", "spec", "build"],
        artifacts: { spec: ".build-loop/1.1/spec.md", verifyCommands: ["npm run check"] },
        storedProfile: "engine",
        taskRow: ROW("Change the button label text"),
      },
    },
  );
  assert.equal(result.tasks[0].profile, "engine", "the stored profile beats auto");
  assert.ok(!stages(calls).some((s) => ["scout", "spec", "research", "build"].includes(s)), stages(calls).join(","));
  assert.equal(stages(calls)[1], "measure");
  assert.match(call(calls, "refute").prompt, /npm run check/);
});

test("resume reuses the recorded measure and a light build", async () => {
  const { calls, result } = await fakeRun(
    { batchReview: false },
    {
      planRow: {
        resuming: true,
        completedStages: ["plan", "build", "measure"],
        artifacts: { measure: { filesChanged: 1, linesChanged: 2, docsOnly: false, touchesTrustBoundary: false, ddlFiles: [] } },
        storedProfile: "mechanical",
        taskRow: ROW("Rotate the auth token on login"),
      },
    },
  );
  assert.equal(result.tasks[0].profile, "mechanical");
  assert.deepEqual(stages(calls), ["plan", "close", "plan"]);
});

test("the plan prompt resumes from the tracked state file, not the local scratch plan", async () => {
  const { calls } = await fakeRun({ batchReview: false });
  const plan = call(calls, "plan").prompt;
  assert.match(plan, /a fresh clone of the pushed branch resumes the same way/);
  assert.match(plan, /git fetch origin <branch>/);
  assert.match(plan, /Build-Loop-Stage: <id> <stage>/);
});

test("the script stays self-contained for the harness", () => {
  assert.doesNotMatch(source, /^(import|export)\s/m);
});

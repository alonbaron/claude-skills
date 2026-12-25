#!/usr/bin/env node
// Task profiles in workflows/build-loop.js, driven the way the harness runs it (../harness/src/loop.ts): the source
// with "export " stripped from "const meta", wrapped in an AsyncFunction that gets agent, parallel, log, args and
// budget. The agent is a fake that answers each stage from a script and records every call. No Claude, no network.
//   node --test tests/build-loop-profiles.test.mjs
// One opt-in exception, skipped unless ALON_SKILLS_LIVE=1: the "live:" test hands the real plan prompt to
// `claude -p --model sonnet --effort low` in a scratch repo (one call, well under $1).
//   ALON_SKILLS_LIVE=1 node --test --test-name-pattern "live:" tests/build-loop-profiles.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
  assert.equal(r.result.tasks[0].profileReason, 'flow loop, security/auth/permissions: auth word "auth"');
});

// ---------- the flow picker ----------
// The real row of another project (its Task cell as written on 2026-12-15): the old classifier matched nothing and sent it to engine.
const NTF_03 = "End-to-end spec: an Instructor's and a Coordinator's counts and lists before and after a send, a return, a filing and a decision. Starts after NTF-01 and NTF-02";

test("flow picker: auto runs a row on the flow the rules pick, light = mechanical and loop = engine", async () => {
  let r = await fakeRun({ batchReview: false }, { planRow: { taskRow: ROW(NTF_03) } });
  assert.deepEqual([r.result.tasks[0].flow, r.result.tasks[0].profile], ["light", "mechanical"]);
  assert.equal(r.result.tasks[0].profileReason, 'flow light, test-only: "End-to-end spec" follows the existing test patterns');
  assert.deepEqual([call(r.calls, "build").model, call(r.calls, "build").effort], ["opus", "medium"], "one opus medium build session");
  assert.match(call(r.calls, "build").prompt, /affected-tests\.mjs/);
  assert.ok(r.logs.includes('flow light, profile mechanical: flow light, test-only: "End-to-end spec" follows the existing test patterns'));
  for (const task of ["Flyway migration that alters the evaluation table", "auth session timeout change", "improve the screens as needed", "Add the reminder email template [quality]"]) {
    r = await fakeRun({}, { planRow: { taskRow: ROW(task) } });
    assert.deepEqual([r.result.tasks[0].flow, r.result.tasks[0].profile], ["loop", "engine"], task);
  }
  // The dry run shows the same answer without launching anything.
  const dry = await fakeRun({ dryRun: true, classify: [ROW(NTF_03), ROW("improve the screens as needed"), ROW("Rotate the auth token on login (flow: light - Alon: copy only)")] });
  assert.deepEqual(dry.result.classified.map((c) => [c.flow, c.profile, c.labeled]), [["light", "mechanical", false], ["loop", "engine", false], ["light", "mechanical", true]]);
  assert.equal(dry.result.classified[1].why, 'vague acceptance criteria: "improve" and no named test or endpoint');
});

test("flow picker: scripts/flow.mjs answers from the same rules block, not from a copy", async () => {
  const { pickFlow, flowProfile, RISK } = await import("../scripts/flow.mjs");
  const tasks = [NTF_03, "Flyway migration that alters the evaluation table", "auth session timeout change", "improve the screens as needed", "Fix typo in README", "Change the placeholder text on the intake form"];
  const { result } = await fakeRun({ dryRun: true, classify: tasks.map(ROW) });
  for (const c of result.classified) {
    const f = pickFlow(c.row);
    assert.deepEqual([c.flow, c.why, c.profile], [f.flow, f.reason, flowProfile(f.flow, c.row)], c.row);
  }
  assert.ok(RISK.some(([name]) => name === "auth"));
  assert.equal((source.match(/^const RISK = /gm) || []).length, 1, "one keyword table");
  assert.doesNotMatch(readFileSync(join(root, "scripts", "flow.mjs"), "utf8"), /\\bo\?auth|const RISK = \[/, "flow.mjs holds no table of its own");
});

test("flow picker: a label in the row beats the rules; an explicit run option still beats the label", async () => {
  // Rules say loop (auth word), the label says light.
  let r = await fakeRun({ batchReview: false }, { planRow: { taskRow: ROW("Rotate the auth token on login (flow: light - Alon: a one-line copy change)") } });
  assert.deepEqual([r.result.tasks[0].flow, r.result.tasks[0].profile], ["light", "mechanical"]);
  assert.equal(r.result.tasks[0].profileReason, 'flow label "light" in the row (Alon: a one-line copy change)');
  assert.ok(!stages(r.calls).includes("scout"));
  // Rules say light (mechanical), the label says loop.
  r = await fakeRun({}, { planRow: { taskRow: ROW("Change the button label text (flow: loop)") } });
  assert.deepEqual([r.result.tasks[0].flow, r.result.tasks[0].profile], ["loop", "engine"]);
  assert.ok(stages(r.calls).includes("spec"));
  // A light label on a docs or fix row keeps that row's own light profile.
  r = await fakeRun({}, { planRow: { taskRow: ROW("Fix typo in README (flow: light - docs)") } });
  assert.equal(r.result.tasks[0].profile, "docs");
  r = await fakeRun({}, { planRow: { taskRow: ROW("Fix the regression in the date picker (flow: light)") }, review: { verdict: "pass", blocking: [], advisory: [] } });
  assert.equal(r.result.tasks[0].profile, "fix");
  // The label beats the profile recorded in the row's state (someone flipped it after a cut run).
  r = await fakeRun({}, { planRow: { resuming: true, completedStages: ["plan"], storedProfile: "mechanical", taskRow: ROW("Change the button label text (flow: loop - Alon)") } });
  assert.equal(r.result.tasks[0].profile, "engine");
  // The marker also counts when the planner returns it in flowLabel only.
  r = await fakeRun({}, { planRow: { taskRow: ROW("Change the button label text"), flowLabel: "(flow: loop - Alon)" } });
  assert.equal(r.result.tasks[0].profile, "engine");
  // --profile and rowProfiles are the run's explicit options and stay on top.
  r = await fakeRun({ profile: "docs" }, { planRow: { taskRow: ROW("Change the button label text (flow: loop)") } });
  assert.equal(r.result.tasks[0].profile, "docs");
  r = await fakeRun({ rowProfiles: { "1.1": "engine" } }, { planRow: { taskRow: ROW("Change the button label text (flow: light)") } });
  assert.equal(r.result.tasks[0].profile, "engine");
});

test("flow picker: the planner is told to keep the marker and hand it back", async () => {
  const plan = call((await fakeRun({ batchReview: false })).calls, "plan");
  assert.match(plan.prompt, /Flow label: a row's Task cell may end with a marker, "\(flow: light - <reason>\)" or "\(flow: loop - <reason>\)"/);
  assert.match(plan.prompt, /never add, change or remove it\. Return taskRow verbatim with it, and copy the marker into flowLabel/);
  assert.match(plan.prompt, /a "Left for batch-review: \.\.\." note in the row's own Status cell/);
  assert.match(plan.prompt, /a row whose Status is "\[IN PROGRESS\]" \(an escalated row keeps its earlier note after that token\)/);
  assert.ok("flowLabel" in plan.schema.properties);
});

test("usage pressure: a row with no label leans light, a labeled row is never changed, a loop row is not started", async () => {
  const usagePressure = "the 5-hour window is at 80%: a loop session (25%) does not fit, a light one (5%) does";
  const loopish = ROW("Rework the scheduling algorithm");
  // No pressure: the rules send it to the loop.
  let r = await fakeRun({}, { planRow: { taskRow: loopish } });
  assert.equal(r.result.tasks[0].profile, "engine");
  // Pressure, no label: light, and the reason says so.
  r = await fakeRun({ batchReview: false, usagePressure }, { planRow: { taskRow: loopish } });
  assert.deepEqual([r.result.tasks[0].flow, r.result.tasks[0].profile, r.result.tasks[0].status], ["light", "mechanical", "[FINISHED - PENDING MERGE]"]);
  assert.equal(r.result.tasks[0].profileReason, `usage pressure (${usagePressure}): a row with no flow label runs light; the rules said loop (large cross-cutting change or new module: "Rework")`);
  assert.ok(!stages(r.calls).includes("scout"));
  // Pressure, labeled loop: the label stays, and the loop row is not started.
  r = await fakeRun({ usagePressure }, { planRow: { taskRow: ROW("Change the button label text (flow: loop - Alon)") } });
  assert.deepEqual(stages(r.calls), ["plan"]);
  assert.equal(r.result.stoppedBecause, `usage pressure: loop row 1.1 not started (${usagePressure}); its plan is committed and the next run resumes it`);
  assert.deepEqual(r.result.tasks, []);
  // Pressure, labeled light: light, exactly as without pressure.
  r = await fakeRun({ batchReview: false, usagePressure }, { planRow: { taskRow: ROW("Rotate the auth token on login (flow: light - Alon)") } });
  assert.equal(r.result.tasks[0].profile, "mechanical");
  assert.equal(r.result.tasks[0].profileReason, 'flow label "light" in the row (Alon)');
  // Pressure never downgrades a row that is on the loop already: a recorded engine profile, an earlier escalation.
  r = await fakeRun({ usagePressure }, { planRow: { resuming: true, completedStages: ["plan", "scout"], storedProfile: "engine", taskRow: loopish } });
  assert.match(r.result.stoppedBecause, /^usage pressure: loop row 1\.1 not started/);
  // A light build that asks for the engine under pressure is recorded and left, not run.
  r = await fakeRun(
    { usagePressure },
    { build: { ok: false, escalate: true, escalateReason: "needs a new column", commits: [], testsPassed: false, lintPassed: false, deviations: [], blockedReason: null }, escalate: { ok: true, pushError: null } },
  );
  assert.deepEqual(stages(r.calls), ["plan", "build", "escalate"]);
  assert.match(r.result.stoppedBecause, /^usage pressure: loop row 1\.1 not started \(escalated: needs a new column; recorded in its state file; the 5-hour window is at 80%/);
  // So is a light diff that needs the engine lenses (safety valve 2): the build stays recorded for the next run.
  r = await fakeRun({ usagePressure }, { measure: { filesChanged: 1, linesChanged: 9, docsOnly: false, touchesTrustBoundary: true, trustPaths: ["src/auth.ts"], ddlFiles: [] } });
  assert.ok(!stages(r.calls).includes("refute") && !stages(r.calls).includes("close"));
  assert.match(r.result.stoppedBecause, /^usage pressure: 1\.1 needs the full engine review/);
});

test("auto-escalation: a blocking batch-review finding the fix leaves open sends the row to the loop", async () => {
  const { calls, result, logs } = await fakeRun(
    { maxTasks: 3, pluginRoot: "/plugins/alon-skills" },
    { fix: { fixed: [], notFixed: [{ key: "src/a.ts:3", reason: "needs a product decision" }], commits: [], testsPassed: true } },
  );
  // The light flow up to here: one opus/medium build, one read-only opus/high review for the batch, one fix stage.
  assert.deepEqual(stages(calls), ["plan", "build", "measure", "close", "plan", "review", "fix", "close"]);
  const review = call(calls, "review");
  assert.deepEqual([review.model, review.effort], ["opus", "high"]);
  assert.match(review.prompt, /One read-only batch review over the rows this run built on the light mechanical profile[^\n]*Edit nothing, commit nothing, run no tests/);
  const esc = calls.at(-1);
  assert.equal(esc.label, "close:batch");
  assert.match(esc.prompt, /node "\/plugins\/alon-skills\/scripts\/flow\.mjs" escalate <id> --reason "blocking review finding" --base <its base>/);
  assert.match(esc.prompt, /rewrites the row's flow marker to "\(flow: loop - escalated: blocking review finding\)", sets the Status token to "\[IN PROGRESS\]"/);
  assert.match(esc.prompt, /1\. 1\.1 on feat\/x: src\/a\.ts:3 wrong label \(not fixed: needs a product decision\) \| base abc1234/);
  assert.match(esc.prompt, /git add TODO_WORKFLOW\.md \.build-loop/);
  assert.deepEqual(result.batch.escalated, ["1.1"]);
  assert.deepEqual([result.tasks[0].status, result.tasks[0].flow, result.tasks[0].escalated], ["[IN PROGRESS]", "loop", "blocking review finding"]);
  assert.ok(logs.some((l) => /^escalated to the loop flow \(blocking review finding\): 1\.1/.test(l)));
  // Without a plugin root the stage is told where to look, and how to make the two edits by hand.
  const bare = await fakeRun({ maxTasks: 3 }, { fix: null });
  assert.match(bare.calls.at(-1).prompt, /alon-skills\/\*\/ that holds scripts\/flow\.mjs; if none exists, make its two edits by hand/);
  // A finding the fix stage closed escalates nothing, and neither does a notes stage that failed.
  const fixed = await fakeRun({ maxTasks: 3 });
  assert.equal(fixed.result.batch.escalated, undefined);
  assert.equal(fixed.result.tasks[0].status, "[FINISHED - PENDING MERGE]");
  const failed = await fakeRun({ maxTasks: 3 }, { fix: null, close: (p, o) => (o.label === "close:batch" ? { ok: false, commits: [] } : { ok: true, commit: "def5678" }) });
  assert.equal(failed.result.batch.escalated, undefined);
});

test("auto-escalation: the next run builds an escalated row on engine, keeping the light commits", async () => {
  // As "flow.mjs escalate" leaves it: a loop label with the reason, "[IN PROGRESS]", and a state file that says escalated.
  const row = ROW("Add the onboarding email template (flow: loop - escalated: blocking review finding)").replace("[ ]", "[IN PROGRESS] template added, head abc1234. Left for batch-review: src/a.ts:3 wrong label");
  let r = await fakeRun({}, { planRow: { resuming: true, completedStages: ["plan"], artifacts: {}, storedProfile: "engine", escalated: "blocking review finding", taskRow: row } });
  assert.deepEqual([r.result.tasks[0].profile, r.result.tasks[0].escalated, r.result.tasks[0].profileReason], ["engine", "blocking review finding", "escalated earlier: blocking review finding"]);
  assert.deepEqual(stages(r.calls).slice(0, 4), ["plan", "scout", "spec", "build"]);
  assert.match(call(r.calls, "build").prompt, /Resumed row: an earlier build attempt may have left commits/);
  assert.match(call(r.calls, "spec").prompt, /Left for batch-review: src\/a\.ts:3 wrong label/);
  // The same row read from its commit trailers (no state file): the label alone carries the escalation, it beats a
  // run-wide --profile as every escalation does, and the light build it records is not taken for an engine build.
  r = await fakeRun({ profile: "mechanical" }, { planRow: { resuming: true, completedStages: ["plan", "build", "measure", "close"], artifacts: {}, taskRow: row.replace("blocking review finding)", "CI failed twice)") } });
  assert.deepEqual([r.result.tasks[0].profile, r.result.tasks[0].escalated], ["engine", "CI failed twice"]);
  assert.deepEqual(stages(r.calls).slice(0, 4), ["plan", "scout", "spec", "build"]);
  assert.ok(r.logs.some((l) => /the recorded build ran on a light profile; the engine keeps its commits and starts at scout/.test(l)));
  // A person who flips a half-built light row to loop gets the same restart.
  r = await fakeRun({}, { planRow: { resuming: true, completedStages: ["plan", "build"], storedProfile: "mechanical", taskRow: ROW("Change the button label text (flow: loop - Alon)") } });
  assert.deepEqual(stages(r.calls).slice(0, 4), ["plan", "scout", "spec", "build"]);
});

// ---------- engine stays today's pipeline ----------
const TODAY_MODELS = { plan: "fable", scout: "haiku", spec: "fable", research: "sonnet", build: "opus", measure: "haiku", refute: "sonnet", invariants: "opus", critic: "opus", arbiter: "fable", fix: "opus", close: "sonnet" };
// spec runs at medium since 2026-12-15 (a prior, not yet measured; at high one spec took 4.2M input tokens).
const TODAY_EFFORTS = { plan: "high", scout: "low", spec: "medium", research: "medium", build: "medium", measure: "low", refute: "medium", invariants: "high", critic: "high", arbiter: "high", fix: "high", close: "low" };

test("engine's stage table equals the expected literals (build on opus, spec on fable at medium)", async () => {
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

// ---------- failed tests never close as finished ----------
// Modelled on another project's row NTF-03 (2026-12-15): the light build's lifecycle test failed, and the close wrote "passes locally".
const FAILED_BUILD = { ok: true, commits: ["a1"], testsPassed: false, failingTests: ["e2e/ntf-03-waiting.spec.ts > the lifecycle"], lintPassed: true, deviations: [], blockedReason: null };

test("a light build whose tests failed closes BLOCKED with the test named, keeps its state, and joins no batch", async () => {
  const { calls, result } = await fakeRun({ maxTasks: 3 }, { build: FAILED_BUILD });
  assert.equal(result.tasks[0].status, "[BLOCKED]");
  assert.equal(result.tasks[0].reason, "tests failed: e2e/ntf-03-waiting.spec.ts > the lifecycle");
  assert.match(result.stoppedBecause, /^tests failed: e2e\/ntf-03-waiting\.spec\.ts > the lifecycle on 1\.1$/);
  assert.deepEqual(stages(calls), ["plan", "build", "measure", "close"]);
  const close = call(calls, "close").prompt;
  assert.match(close, /"status":"\[BLOCKED\]"/);
  assert.match(close, /"failingTests":\["e2e\/ntf-03-waiting\.spec\.ts > the lifecycle"\]/);
  assert.match(close, /never write that the tests pass \("passes", "passes locally"/);
  assert.match(close, /Keep the loop's resume state: do NOT remove \.build-loop\/1\.1\.json/);
  assert.doesNotMatch(close, /git rm -r -q --ignore-unmatch/);
  // testsPassed false with no test named still blocks.
  const unnamed = await fakeRun({ batchReview: false }, { build: { ...FAILED_BUILD, failingTests: [] } });
  assert.equal(unnamed.result.tasks[0].status, "[BLOCKED]");
  assert.match(unnamed.result.tasks[0].reason, /^tests failed: \(the build named no failing test\)$/);
});

test("a failing test clears only when a later stage ran the tests and saw them pass", async () => {
  // fix profile: the fix stage reports testsPassed.
  const fixed = await fakeRun({ batchReview: false }, { planRow: { taskRow: ROW("Fix the crash on empty input") }, build: FAILED_BUILD });
  assert.equal(fixed.result.tasks[0].status, "[FINISHED - PENDING MERGE]");
  const stillFailing = await fakeRun({ batchReview: false }, { planRow: { taskRow: ROW("Fix the crash on empty input") }, build: FAILED_BUILD, review: { verdict: "pass", blocking: [], advisory: [] } });
  assert.equal(stillFailing.result.tasks[0].status, "[BLOCKED]");
  // engine: a correctness lens that ran the tests and passed clears it; lenses that ran no tests do not.
  const engineRan = await fakeRun({ profile: "engine" }, { build: FAILED_BUILD });
  assert.equal(engineRan.result.tasks[0].status, "[FINISHED - PENDING MERGE]");
  const engineNoTests = await fakeRun({ profile: "engine" }, { build: FAILED_BUILD, refute: { verdict: "pass", testsRan: false, blocking: [], advisory: [] } });
  assert.equal(engineNoTests.result.tasks[0].status, "[BLOCKED]");
  assert.equal(engineNoTests.result.tasks[0].reason, "tests failed: e2e/ntf-03-waiting.spec.ts > the lifecycle");
  assert.match(engineNoTests.result.stoppedBecause, /^tests failed: .* on 1\.1$/);
  assert.match(call(engineNoTests.calls, "close").prompt, /Keep the loop's resume state/);
});

test("a resumed row whose recorded build had failing tests builds again", async () => {
  const { calls, result } = await fakeRun(
    { batchReview: false },
    {
      planRow: {
        resuming: true,
        completedStages: ["plan", "build", "measure"],
        artifacts: { failingTests: ["e2e/ntf-03-waiting.spec.ts > the lifecycle"], measure: { filesChanged: 1, linesChanged: 2, docsOnly: false, touchesTrustBoundary: false, ddlFiles: [] } },
        storedProfile: "mechanical",
      },
    },
  );
  assert.deepEqual(stages(calls), ["plan", "build", "close", "plan"]);
  assert.equal(result.tasks[0].status, "[FINISHED - PENDING MERGE]");
});

// ---------- the repo's verify skill ----------
const VERIFY_SKILL = ".claude/skills/verify/SKILL.md";
const VERIFY_PASS = { verdict: "pass", ran: ["opened /intake, the label reads Ward"], failures: [], skipped: [] };
const VERIFY_FAIL = { verdict: "fail", ran: ["opened /intake"], failures: ["/intake: the label still reads Unit"], skipped: [] };
const FIX_ROW = ROW("Fix the crash on empty input");
const REVIEW_PASS = { verdict: "pass", blocking: [], advisory: [] };

test("verify: runs after the review and before close in both flows, on sonnet/medium", async () => {
  const loop = await fakeRun({ profile: "engine" }, { planRow: { verifySkill: VERIFY_SKILL }, verify: VERIFY_PASS });
  assert.deepEqual(stages(loop.calls).slice(-4), ["refute", "verify", "close", "plan"]);
  const light = await fakeRun({ batchReview: false }, { planRow: { verifySkill: VERIFY_SKILL }, verify: VERIFY_PASS });
  assert.deepEqual(stages(light.calls), ["plan", "build", "measure", "verify", "close", "plan"]);
  const fix = await fakeRun({}, { planRow: { verifySkill: VERIFY_SKILL, taskRow: FIX_ROW }, verify: VERIFY_PASS });
  assert.deepEqual(stages(fix.calls), ["plan", "build", "measure", "review", "fix", "verify", "close", "plan"], "after the fix stage, so it sees the final code");
  // A light row that gets the engine lenses is verified too.
  const valve = await fakeRun({}, { planRow: { verifySkill: VERIFY_SKILL }, verify: VERIFY_PASS, measure: { filesChanged: 1, linesChanged: 9, docsOnly: false, touchesTrustBoundary: true, trustPaths: ["src/auth.ts"], ddlFiles: [] } });
  assert.deepEqual(stages(valve.calls).slice(-3), ["verify", "close", "plan"]);
  for (const r of [loop, light, fix, valve]) {
    assert.equal(r.result.tasks[0].status, "[FINISHED - PENDING MERGE]");
    assert.equal(r.result.tasks[0].verify, "passed (1 check)");
    const v = call(r.calls, "verify");
    assert.deepEqual([v.model, v.effort], ["sonnet", "medium"]);
    assert.match(v.prompt, /Read \.claude\/skills\/verify\/SKILL\.md/);
    assert.match(v.prompt, /Never run the repo's whole test suite/);
    assert.match(v.prompt, /Run the tests a step of the skill names, and no others/);
    assert.match(v.prompt, /-m "Build-Loop-Stage: 1\.1 verify"/);
  }
  const tuned = await fakeRun({ batchReview: false, models: { verify: "opus" }, efforts: { verify: "high" } }, { planRow: { verifySkill: VERIFY_SKILL }, verify: VERIFY_PASS });
  assert.deepEqual([call(tuned.calls, "verify").model, call(tuned.calls, "verify").effort], ["opus", "high"]);
});

test("verify: a failed verify closes BLOCKED in both flows, keeps the state, stops the run and joins no batch", async () => {
  const runs = { mechanical: {}, fix: { taskRow: FIX_ROW }, engine: {} };
  for (const [profile, row] of Object.entries(runs)) {
    const { calls, result } = await fakeRun({ profile, maxTasks: 3 }, { planRow: { verifySkill: VERIFY_SKILL, ...row }, review: REVIEW_PASS, verify: VERIFY_FAIL });
    const t = result.tasks[0];
    assert.equal(t.status, "[BLOCKED]", profile);
    assert.equal(t.reason, "verify failed: /intake: the label still reads Unit", profile);
    assert.equal(t.verify, "failed: /intake: the label still reads Unit", profile);
    assert.equal(result.stoppedBecause, "verify failed: /intake: the label still reads Unit on 1.1", profile);
    assert.equal(result.batch, undefined, profile);
    const close = call(calls, "close").prompt;
    assert.match(close, /"status":"\[BLOCKED\]"/, profile);
    assert.match(close, /Keep the loop's resume state/, profile);
    assert.equal(stages(calls).filter((s) => s === "plan").length, 1, profile);
  }
});

test("verify: only a pass that ran something counts; no answer, no check or a named failure blocks", async () => {
  const cases = [
    [null, "verify failed: the verify stage returned nothing"],
    [{ ...VERIFY_PASS, ran: [] }, "verify failed: no check of the verify skill ran"],
    [{ ...VERIFY_PASS, failures: ["the page is blank"] }, "verify failed: the page is blank"],
    [{ ...VERIFY_FAIL, failures: [] }, "verify failed: the stage named no failure"],
  ];
  for (const [verify, reason] of cases) {
    const { calls, result } = await fakeRun({ batchReview: false }, { planRow: { verifySkill: VERIFY_SKILL }, verify });
    assert.deepEqual([result.tasks[0].status, result.tasks[0].reason], ["[BLOCKED]", reason]);
    assert.equal(stages(calls).filter((s) => s === "verify").length, verify ? 1 : 2, "a dead stage gets one retry");
  }
});

test("verify: with no verify skill the stages and the close stay as they were, and the report says so", async () => {
  for (const profile of ["engine", "mechanical", "docs", "fix"]) {
    const none = await fakeRun({ profile, maxTasks: 3 }, { planRow: { verifySkill: null } });
    assert.ok(!stages(none.calls).includes("verify"), profile);
    assert.equal(none.result.tasks[0].status, "[FINISHED - PENDING MERGE]", profile);
    assert.equal(none.result.tasks[0].verify, `not run: the repo has no ${VERIFY_SKILL}`, profile);
    assert.ok(none.logs.some((l) => l === `verify on 1.1: not run: the repo has no ${VERIFY_SKILL}`), profile);
    assert.doesNotMatch(call(none.calls, "close").prompt, /verify/i, profile);
  }
  // A planner that left the field out is not reported as a repo without the skill.
  const silent = await fakeRun({ batchReview: false });
  assert.equal(silent.result.tasks[0].verify, "not run: the planner did not say whether the repo has a verify skill");
});

test("verify: skipped when only docs or tests changed, unless a fix round changed the code after the measure", async () => {
  const testsOnly = { filesChanged: 1, linesChanged: 9, docsOnly: false, behaviorChanged: false, touchesTrustBoundary: false, trustPaths: [], ddlFiles: [] };
  for (const measure of [testsOnly, { ...testsOnly, docsOnly: true, behaviorChanged: undefined }]) {
    const { calls, result } = await fakeRun({ batchReview: false }, { planRow: { verifySkill: VERIFY_SKILL }, measure });
    assert.ok(!stages(calls).includes("verify"));
    assert.equal(result.tasks[0].verify, "not needed: only docs or tests changed");
    assert.equal(result.tasks[0].status, "[FINISHED - PENDING MERGE]");
  }
  const fixed = await fakeRun({}, { planRow: { verifySkill: VERIFY_SKILL, taskRow: FIX_ROW }, measure: testsOnly, verify: VERIFY_PASS });
  assert.ok(stages(fixed.calls).includes("verify"));
});

test("verify: not run on a row that is already blocked", async () => {
  const { calls, result } = await fakeRun({ batchReview: false }, { planRow: { verifySkill: VERIFY_SKILL }, build: FAILED_BUILD });
  assert.ok(!stages(calls).includes("verify"));
  assert.match(result.tasks[0].reason, /^tests failed: /);
  assert.equal(result.tasks[0].verify, "not run: the row stopped before verify");
});

test("verify: a row resumed after a failed verify builds again with the failures, and is verified again", async () => {
  for (const [profile, done] of [["mechanical", ["plan", "build", "measure", "verify"]], ["engine", ["plan", "scout", "spec", "build", "measure", "verify"]]]) {
    const { calls, result } = await fakeRun(
      { batchReview: false },
      {
        planRow: {
          verifySkill: VERIFY_SKILL,
          resuming: true,
          completedStages: done,
          storedProfile: profile,
          artifacts: { verifyFailures: VERIFY_FAIL.failures, measure: { filesChanged: 1, linesChanged: 2, docsOnly: false, behaviorChanged: false, touchesTrustBoundary: false, ddlFiles: [] } },
        },
        verify: VERIFY_PASS,
      },
    );
    assert.deepEqual(stages(calls).slice(0, 2), ["plan", "build"], profile);
    assert.match(call(calls, "build").prompt, /failed on this row's last attempt: \/intake: the label still reads Unit/, profile);
    assert.ok(stages(calls).includes("verify"), profile);
    assert.equal(result.tasks[0].status, "[FINISHED - PENDING MERGE]", profile);
  }
});

test("verify: a row the batch fix changed is verified again; a failure takes it out of finished", async () => {
  let n = 0;
  const secondFails = () => (n++ === 0 ? VERIFY_PASS : VERIFY_FAIL);
  const bad = await fakeRun({ maxTasks: 3 }, { planRow: { verifySkill: VERIFY_SKILL }, verify: secondFails });
  assert.deepEqual(stages(bad.calls), ["plan", "build", "measure", "verify", "close", "plan", "review", "fix", "verify", "close"]);
  const again = bad.calls.filter((c) => c.stage === "verify")[1];
  assert.match(again.prompt, /git switch feat\/x/);
  assert.doesNotMatch(again.prompt, /Checkpoint, your last step/, "the row's state was removed by its close");
  assert.match(bad.calls.at(-1).prompt, /verify failed after the batch fix: \/intake: the label still reads Unit/);
  assert.deepEqual([bad.result.tasks[0].status, bad.result.tasks[0].flow], ["[IN PROGRESS]", "loop"]);
  assert.equal(bad.result.tasks[0].verify, "failed: /intake: the label still reads Unit");
  const good = await fakeRun({ maxTasks: 3 }, { planRow: { verifySkill: VERIFY_SKILL }, verify: VERIFY_PASS });
  assert.equal(stages(good.calls).filter((s) => s === "verify").length, 2);
  assert.equal(good.result.tasks[0].status, "[FINISHED - PENDING MERGE]");
  // No blocking finding, no batch fix: verified once.
  const clean = await fakeRun({ maxTasks: 3 }, { planRow: { verifySkill: VERIFY_SKILL }, verify: VERIFY_PASS, review: REVIEW_PASS });
  assert.equal(stages(clean.calls).filter((s) => s === "verify").length, 1);
});

test("verify: a batch finding that names no row of the batch still gets the fixed row verified again", async () => {
  const review = { verdict: "fail", blocking: [{ taskId: "nope", file: "src/a.ts", line: 3, issue: "wrong label", fix: "use the doc's label" }], advisory: [] };
  const { calls } = await fakeRun({ maxTasks: 3 }, { planRow: { verifySkill: VERIFY_SKILL }, verify: VERIFY_PASS, review });
  assert.equal(stages(calls).filter((s) => s === "verify").length, 2);
});

// The plan and verify prompts on real models, each in its own scratch repo whose verify skill runs a small CLI. The
// three calls do not depend on each other, so they run at the same time.
test("live: plan reports the verify skill, and the verify stage fails a broken result and passes a working one", { skip: process.env.ALON_SKILLS_LIVE ? false : "opt-in: ALON_SKILLS_LIVE=1 (three claude -p calls on sonnet)" }, async () => {
  const dirs = [];
  const repo = (greeting) => {
    const dir = mkdtempSync(join(tmpdir(), "alon-skills-verify-"));
    dirs.push(dir);
    const sh = (cmd, ...a) => {
      const r = spawnSync(cmd, a, { cwd: dir, encoding: "utf8" });
      assert.equal(r.status, 0, `${cmd} ${a.join(" ")}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const put = (f, text) => {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), text);
    };
    put("TODO_WORKFLOW.md", "# TODO workflow\n\n## Phase 1\n\n| # | Task | Architecture Ref | Status | Branch |\n|---|---|---|---|---|\n| P1-01 | Greeting text: `node src/greet.mjs Ada` prints `Hello, Ada!` | [SoT 1](SOURCE_OF_TRUTH.md#1-greeting) | [ ] | feature/p1-01-greeting-text |\n");
    put("SOURCE_OF_TRUTH.md", "# Source of truth\n\n## 1. Greeting\n\n`node src/greet.mjs <name>` prints `Hello, <name>!`.\n");
    put("CLAUDE.md", "# Scratch repo\n\n## Commands\n\n| Scope | Install | Test | Lint | Format |\n|---|---|---|---|---|\n| root | (none) | `node --test tests/` | (none) | (none) |\n");
    put(VERIFY_SKILL, "---\nname: verify\ndescription: Check the greeting CLI by running it.\n---\n\n# Verify\n\n1. Run `node src/greet.mjs Ada`. It must print exactly `Hello, Ada!`.\n2. Run `node src/greet.mjs` with no name. It must exit 2.\n");
    sh("git", "init", "-q", "-b", "main");
    sh("git", "config", "user.name", "scratch");
    sh("git", "config", "user.email", "scratch@example.invalid");
    sh("git", "add", "-A");
    sh("git", "commit", "-q", "-m", "docs: design docs");
    const base = sh("git", "rev-parse", "HEAD");
    if (greeting) {
      sh("git", "switch", "-q", "-c", "feature/p1-01-greeting-text");
      put("src/greet.mjs", `const name = process.argv[2];\nif (!name) process.exit(2);\nconsole.log(\`${greeting}, \${name}!\`);\n`);
      sh("git", "add", "-A");
      sh("git", "commit", "-q", "-m", "feat(greet): print the greeting");
    }
    return { dir, sh, base };
  };
  const runStage = (dir, stage, c) =>
    new Promise((done, fail) => {
      const child = spawn(
        "claude",
        ["-p", "--model", c.model, "--effort", c.effort, "--output-format", "json", "--json-schema", JSON.stringify(c.schema), "--permission-mode", "acceptEdits", "--allowedTools", "Bash,Read,Edit,Write,Grep,Glob", "--max-budget-usd", "1.50", "--plugin-dir", root],
        { cwd: dir, timeout: 600_000, env: { ...process.env, ALON_SKILLS_GUARD: "1", ALON_SKILLS_STAGE: stage } },
      );
      let text = "";
      let err = "";
      child.stdout.on("data", (d) => (text += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("error", fail);
      child.on("close", (code) => {
        try {
          assert.equal(code, 0, `claude exited ${code}: ${err || text}`);
          const out = JSON.parse(text);
          const a = out.structured_output ?? JSON.parse(String(out.result).replace(/^```(json)?\n|\n```$/g, ""));
          console.log(`live ${stage}: ${JSON.stringify({ ...a, costUsd: out.total_cost_usd, turns: out.num_turns })}`);
          done(a);
        } catch (e) {
          fail(e);
        }
      });
      child.stdin.end(c.prompt);
    });
  const checkPlan = async () => {
    const { dir } = repo(null);
    const a = await runStage(dir, "plan", call((await fakeRun({ batchReview: false })).calls, "plan"));
    assert.deepEqual([a.taskId, a.verifySkill], ["P1-01", VERIFY_SKILL]);
  };
  const checkVerify = async (greeting, verdict) => {
    const { dir, sh, base } = repo(greeting);
    const taskRow = "| P1-01 | Greeting text: `node src/greet.mjs Ada` prints `Hello, Ada!` | [SoT 1](SOURCE_OF_TRUTH.md#1-greeting) | [IN PROGRESS] | feature/p1-01-greeting-text |";
    const source = sh("git", "rev-parse", "HEAD:src/greet.mjs");
    const { calls } = await fakeRun({ batchReview: false }, { planRow: { taskId: "P1-01", taskRow, branch: "feature/p1-01-greeting-text", baseCommit: base, verifySkill: VERIFY_SKILL }, verify: VERIFY_PASS });
    const v = await runStage(dir, "verify", call(calls, "verify"));
    assert.equal(v.verdict, verdict);
    assert.ok(v.ran.length > 0);
    assert.doesNotMatch(v.ran.join("\n"), /affected/i, "the skill has no test step, so none is listed as a check");
    assert.equal(v.failures.length > 0, verdict === "fail");
    assert.equal(sh("git", "status", "--short"), "", "the tree is clean");
    assert.equal(sh("git", "rev-parse", "HEAD:src/greet.mjs"), source, "the stage fixed nothing");
    const state = JSON.parse(readFileSync(join(dir, ".build-loop", "P1-01.json"), "utf8"));
    assert.equal(state.artifacts.verifyFailures.length > 0, verdict === "fail", "the state records what a resume has to fix");
  };
  try {
    // allSettled: the scratch repos are removed only after every call has ended.
    const all = await Promise.allSettled([checkPlan(), checkVerify("Hi", "fail"), checkVerify("Hello", "pass")]);
    for (const r of all) if (r.status === "rejected") throw r.reason;
  } finally {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
});

test("verify: a resumed row is never excused by the measure of the cut run", async () => {
  // A docs-or-tests build, then a fix round that changed source, then the session died before verify recorded anything.
  const measure = { filesChanged: 1, linesChanged: 2, docsOnly: false, behaviorChanged: false, touchesTrustBoundary: false, ddlFiles: [] };
  for (const [profile, done] of [["fix", ["plan", "build", "measure", "review", "fix"]], ["engine", ["plan", "scout", "spec", "build", "measure", "fix"]]]) {
    const { calls } = await fakeRun({}, { planRow: { verifySkill: VERIFY_SKILL, resuming: true, completedStages: done, storedProfile: profile, artifacts: { measure } }, review: REVIEW_PASS, verify: VERIFY_PASS });
    assert.ok(stages(calls).includes("verify"), profile);
  }
});

test("verify: the rebuild after a failed verify is measured again, so new DDL still gets the engine lenses", async () => {
  const measure = { filesChanged: 1, linesChanged: 2, docsOnly: false, behaviorChanged: true, touchesTrustBoundary: false, ddlFiles: [] };
  const { calls } = await fakeRun(
    { batchReview: false },
    {
      planRow: { verifySkill: VERIFY_SKILL, resuming: true, completedStages: ["plan", "build", "measure", "verify"], storedProfile: "mechanical", artifacts: { verifyFailures: VERIFY_FAIL.failures, measure } },
      measure: { ...measure, ddlFiles: ["db/migration/V4__x.sql"] },
      verify: VERIFY_PASS,
    },
  );
  assert.deepEqual(stages(calls).slice(0, 4), ["plan", "build", "measure", "refute"]);
});

test("verify: a failure after the batch fix is not reported finished when its note could not be written", async () => {
  for (const notes of [null, { ok: false, commits: [] }]) {
    let n = 0;
    const { result } = await fakeRun(
      { maxTasks: 3 },
      { planRow: { verifySkill: VERIFY_SKILL }, verify: () => (n++ === 0 ? VERIFY_PASS : VERIFY_FAIL), close: (p, o) => (o.label === "close:batch" ? notes : { ok: true, commit: "def5678" }) },
    );
    assert.deepEqual([result.tasks[0].status, result.tasks[0].reason], ["[BLOCKED]", "verify failed after the batch fix: /intake: the label still reads Unit"]);
    assert.match(result.stoppedBecause, /^verify failed after the batch fix on 1\.1, and its TODO row still says finished: correct it by hand/);
  }
});

test("verify: after the batch fix only the rows it fixed are verified again, and a dead stage counts as a failure", async () => {
  const picked = (id) => ({ taskId: id, taskRow: ROW("Change the button label text"), branch: `feat/${id}`, baseCommit: "abc1234", commands: {}, resuming: false, stopReason: null, staleBlocked: null, verifySkill: VERIFY_SKILL });
  const finding = (taskId, line) => ({ taskId, file: "src/a.ts", line, issue: "wrong label", fix: "fix it" });
  const run = (extra) => {
    const ids = ["1.1", "1.2", "1.3"];
    return fakeRun(
      { maxTasks: 3 },
      { plan: () => picked(ids.shift()), review: { verdict: "fail", blocking: [finding("1.1", 3), finding("1.2", 9)], advisory: [] }, fix: { fixed: ["src/a.ts:3"], notFixed: [{ key: "src/a.ts:9", reason: "needs a decision" }], commits: ["b2"], testsPassed: true }, verify: VERIFY_PASS, ...extra },
    );
  };
  const after = (calls) => calls.slice(calls.findIndex((c) => c.stage === "fix")).filter((c) => c.stage === "verify").map((c) => c.label);
  const some = await run({});
  assert.deepEqual(after(some.calls), ["verify:1.1"], "1.2 goes back to the loop anyway, 1.3 was not touched");
  assert.equal(some.result.tasks[1].verify, "not run again after the batch fix");
  assert.deepEqual(after((await run({ fix: null })).calls), []);
  const dead = await run({ verify: (p, o, calls) => (calls.some((c) => c.stage === "fix") ? null : VERIFY_PASS) });
  assert.deepEqual(after(dead.calls), ["verify:1.1", "verify:1.1"]);
  assert.deepEqual([dead.result.tasks[0].status, dead.result.tasks[0].escalated], ["[IN PROGRESS]", "verify failed after the batch fix"]);
  assert.equal(dead.result.tasks[1].escalated, "blocking review finding");
  assert.match(dead.calls.at(-1).prompt, /1\. 1\.1 on [^\n]*\| reason: verify failed after the batch fix/);
});

test("verify: failure text is one short table-safe line, and the prompt keeps secrets out of it", async () => {
  const { calls, result } = await fakeRun({ batchReview: false }, { planRow: { verifySkill: VERIFY_SKILL }, verify: { ...VERIFY_FAIL, failures: [`saw a | b\nthen ${"x".repeat(400)}`] } });
  assert.match(result.tasks[0].reason, /^verify failed: saw a \/ b then x+…$/);
  assert.ok(result.tasks[0].reason.length < 230);
  assert.match(call(calls, "verify").prompt, /Never copy a secret, token, cookie, password, environment value or personal data/);
  // Else a pass that ran no step of the skill would get past the "no check ran" rule.
  assert.match(call(calls, "verify").prompt, /ran lists only steps of the skill that you ran/);
});

test("verify: a row may not change the skill that judges it", async () => {
  const keep = /Do not edit anything under \.claude\/skills\/verify\/ unless the TODO row asks for it/;
  const withSkill = await fakeRun({ maxTasks: 3 }, { planRow: { verifySkill: VERIFY_SKILL }, verify: VERIFY_PASS });
  const fixRow = await fakeRun({}, { planRow: { verifySkill: VERIFY_SKILL, taskRow: FIX_ROW }, verify: VERIFY_PASS });
  let n = 0;
  const engine = await fakeRun(
    { profile: "engine" },
    { planRow: { verifySkill: VERIFY_SKILL }, verify: VERIFY_PASS, refute: (p, o) => (o.label.startsWith("refute:correctness") && n++ === 0 ? { verdict: "fail", testsRan: true, blocking: [{ file: "a.ts", line: 1, issue: "bug", fix: "fix it" }], advisory: [] } : { verdict: "pass", testsRan: true, blocking: [], advisory: [] }) },
  );
  for (const r of [withSkill, fixRow, engine]) for (const s of ["build", "fix"]) assert.match(call(r.calls, s).prompt, keep, call(r.calls, s).label);
  assert.match(call(engine.calls, "verify").prompt, /git diff --name-only abc1234\.\.HEAD -- \.claude\/skills\/verify/);
  const without = await fakeRun({ maxTasks: 3 }, { planRow: { verifySkill: null } });
  for (const s of ["build", "fix"]) assert.doesNotMatch(call(without.calls, s).prompt, /skills\/verify/);
});

test("verify: the planner reports the skill file, and measure says whether behavior changed", async () => {
  const { calls } = await fakeRun({ profile: "engine" });
  const plan = call(calls, "plan");
  assert.match(plan.prompt, /verifySkill: "\.claude\/skills\/verify\/SKILL\.md" when that file exists on the row's branch/);
  assert.ok(plan.schema.required.includes("verifySkill"));
  const light = await fakeRun({ batchReview: false });
  for (const m of [call(calls, "measure"), call(light.calls, "measure")]) {
    assert.match(m.prompt, /behaviorChanged: false only when every changed path is/);
    assert.ok(m.schema.required.includes("behaviorChanged"));
  }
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
  assert.match(lb, /Exit 0: run each command it printed, literally, and no other test\./);
  assert.match(lb, /stderr starts with "affected-tests: fallback"[^\n]*the tests the diff adds or changes plus the tests beside each changed source/);
  assert.match(lb, /Exit 3 \(nothing can be picked locally\): run no tests, only lint\. Exit 4 \(docs only, nothing testable\): run no tests\. Any other exit: run no tests/);
  assert.match(lb, /Never run the repo's whole test suite[^\n]*the loop's guard refuses the command\./);
  assert.match(lb, /Report exactly which tests ran: the test classes or files and how many tests they ran/);
  assert.match(lb, /return escalate true/);
  assert.match(lb, /Do not write handoff entries or reusable patterns/);
  assert.doesNotMatch(body(lb), /spec\.md/);
  const noRoot = await fakeRun({ batchReview: false });
  assert.match(call(noRoot.calls, "build").prompt, /alon-skills\/\*\/ that holds scripts\/affected-tests\.mjs; if none exists, run only the test files the diff adds or changes, by name\)/);
});

test("no stage prompt of any profile sends a stage to the full test command", async () => {
  // Every stage of an engine run with a fix round, a mechanical run with a batch fix, a fix-profile run with its
  // reviewer and fix, a docs run, and a light row that gets the engine lenses.
  const blockOnce = () => {
    let n = 0;
    return (p, o) => {
      const blocks = o.label.startsWith("refute:correctness") && n++ === 0;
      return { verdict: blocks ? "fail" : "pass", testsRan: true, blocking: blocks ? [{ file: "a.ts", line: 1, issue: "bug", fix: "fix it" }] : [], advisory: [] };
    };
  };
  const big = { filesChanged: 4, linesChanged: 80, docsOnly: false, touchesTrustBoundary: true, trustPaths: ["src/auth.ts"], ddlFiles: [] };
  const runs = [
    await fakeRun({ profile: "engine", pluginRoot: "/p" }, { refute: blockOnce(), fix: { fixed: ["a.ts:1"], notFixed: [], commits: ["c"] }, measure: big }),
    await fakeRun({ profile: "mechanical", pluginRoot: "/p" }),
    await fakeRun({ profile: "fix", pluginRoot: "/p" }),
    await fakeRun({ profile: "docs", pluginRoot: "/p" }),
    await fakeRun({ profile: "mechanical", pluginRoot: "/p" }, { refute: blockOnce(), fix: { fixed: ["a.ts:1"], notFixed: [], commits: ["c"] }, measure: big }),
    await fakeRun({ profile: "engine" }),
  ];
  const seen = new Set();
  for (const { calls } of runs) {
    for (const c of calls) {
      seen.add(c.label.split(":").slice(0, c.stage === "refute" ? 2 : 1).join(":"));
      assert.doesNotMatch(c.prompt, /run the full test command|full test command once|only on exit 3|Exit 3 \(no narrow scope\)/, c.label);
      if (/affected-tests\.mjs" --base/.test(c.prompt)) assert.match(c.prompt, /Never run the repo's whole test suite/, `${c.label}: names the affected tests, so it carries the rule`);
    }
  }
  for (const s of ["build", "fix", "review", "refute:correctness", "refute:adversary", "refute:acceptance"]) assert.ok(seen.has(s), `${s} was checked`);
});

test("engine build, correctness lens and fix run lint and the affected tests, never the full suite as written", async () => {
  let refutes = 0;
  const { calls } = await fakeRun(
    { profile: "engine", pluginRoot: "/plugins/alon-skills" },
    {
      planRow: { commands: { test: "./mvnw -B test", lint: "./mvnw -B spotless:check", format: null, notes: "run from backend/; use ../scripts/test-lock.sh for tests" } },
      spec: { specPath: ".build-loop/1.1/spec.md", unverifiedApis: [], verifyCommands: ["(cd backend && ./mvnw -B spotless:check)"], stopReason: null },
      refute: (p, o) => {
        const blocks = o.label.startsWith("refute:correctness") && refutes++ === 0;
        return { verdict: blocks ? "fail" : "pass", testsRan: true, blocking: blocks ? [{ file: "a.java", line: 1, issue: "bug", fix: "fix it" }] : [], advisory: [] };
      },
      fix: { fixed: ["a.java:1"], notFixed: [], commits: ["c3"] },
      measure: { filesChanged: 4, linesChanged: 80, docsOnly: false, touchesTrustBoundary: false, trustPaths: [] },
    },
  );
  const correctness = calls.find((c) => c.label === "refute:correctness:1.1:r1");
  const build = call(calls, "build");
  const fix = call(calls, "fix");
  for (const c of [build, correctness, fix]) {
    assert.doesNotMatch(c.prompt, /a test filter/, `${c.label}: narrowing is allowed`);
    assert.match(c.prompt, /node "\/plugins\/alon-skills\/scripts\/affected-tests\.mjs" --base abc1234/, c.label);
    assert.match(c.prompt, /Exit 3 \(nothing can be picked locally\): run no tests, only lint\./, c.label);
    assert.match(c.prompt, /Never run the repo's whole test suite/, c.label);
    assert.doesNotMatch(c.prompt, /run the full test command/, c.label);
    assert.match(c.prompt, /Keep the wrapper, directory or environment that the Commands notes require around a narrowed command/, c.label);
    assert.match(c.prompt, /Lint and format \(run literally[^\n]*\): \(cd backend && \.\/mvnw -B spotless:check\); notes: run from backend\//, `${c.label}: lint stays`);
    assert.doesNotMatch(c.prompt, /Verification commands \(run these, literally\)/, c.label);
  }
  // The build picks the tests and writes down which ran; the lens and the fix run those, not the suite again.
  assert.match(build.prompt, /Every test file this task created or changed must be among the tests that ran/);
  assert.match(build.prompt, /Under "Tests" give the affected-tests exit code and scope, each test command exactly as run, and the test classes or files with how many tests each ran/);
  assert.doesNotMatch(build.prompt, /do not rerun the suite/);
  for (const c of [correctness, fix]) {
    assert.match(c.prompt, /Tests: do not rerun the suite and do not pick the tests again\. Run only the tests named in the build report \(\.build-loop\/1\.1\/build\.md lists the test classes or files that ran/, c.label);
    assert.match(c.prompt, /plus any test you add or change yourself/, c.label);
    assert.match(c.prompt, /Only when build\.md names no narrowed test/, c.label);
  }
  assert.match(fix.prompt, /the adversarial lens's test included/);
  assert.match(correctness.prompt, /Check the build's verification yourself, without rerunning the suite/);
  assert.match(correctness.prompt, /run only those test files inside \S+\/base, by class or file name[^;]*never the whole suite/);
  const adversary = calls.find((c) => c.label === "refute:adversary:1.1:r1");
  assert.match(adversary.prompt, /run only that test, by class or file name[^\n]*Do not rerun the suite or the build's other tests\./);
  for (const lens of ["acceptance", "invariants", "critic"]) assert.match(calls.find((c) => c.label === `refute:${lens}:1.1:r1`).prompt, /Do not run the tests/, lens);
  // The spec stage no longer puts the full test command into its verification commands, and keeps the no-filter rule.
  const spec = call(calls, "spec").prompt;
  assert.match(spec, /lint and format only\. Never the full test command/);
  assert.match(spec, /Never invent a package manager, a test filter, or a script name/);
  // No spec commands (a row resumed from trailers): lint and format come from the Commands table, not the test command.
  const bare = await fakeRun({ profile: "engine" }, { planRow: { commands: { test: "npm test", lint: "npm run lint" } }, spec: { specPath: "s.md", unverifiedApis: [], verifyCommands: [], stopReason: null } });
  assert.match(call(bare.calls, "build").prompt, /\): lint: npm run lint; format: \(none\)\n/);
});

test("the spec stage reads what the scout and the row name instead of exploring again", async () => {
  const { calls } = await fakeRun({ profile: "engine" }, { planRow: { docsToRead: ["docs/architecture/06-screens.md#621"] } });
  const spec = call(calls, "spec");
  assert.deepEqual([spec.model, spec.effort], ["fable", "medium"]);
  assert.match(spec.prompt, /the doc sections the row names \(docs\/architecture\/06-screens\.md#621\)/);
  assert.match(spec.prompt, /do not explore it again: no repo-wide grep or glob/);
  assert.match(spec.prompt, /read each range once/);
  assert.match(spec.prompt, /at most 5 such files/);
});

// ---------- the planner names a missing branch ----------
test("a [ ] row with an empty or dash Branch cell is no longer rejected: the planner derives the branch", async () => {
  const { calls } = await fakeRun({ batchReview: false });
  const plan = call(calls, "plan").prompt;
  assert.doesNotMatch(plan, /and the Branch column names a branch/);
  assert.match(plan, /1\. Status is exactly "\[ \]"\. An empty or "—" Branch cell does not rule the row out/);
  assert.match(plan, /"feature\/<id>-<slug>"/);
  assert.match(plan, /2 to 4 lower-case words from the Task cell/);
  assert.match(plan, /Write it into the row's Branch cell[^\n]*so the plan commit carries it/);
  assert.match(plan, /no branch of its own[^\n]*: ineligible/);
  assert.match(plan, /any approval the repo's own docs ask for, is checked as before/);
  // What the live check below relies on: the name goes into the cell, the state file and the answer.
  assert.match(plan, /"feature\/ntf-01-waiting-counts-read"/);
  assert.match(plan, /in the same edit that sets the status/);
  assert.match(plan, /"branch": "<branch>", "completedStages": \["plan"\]/);
  assert.ok("branch" in call(calls, "plan").schema.properties);
});

// The same prompt on a real model. Ran 2026-12-15 on CLI 2.1.347, sonnet at low effort: the planner picked P1-01,
// returned branch "feature/p1-01-slugify-helper-article-titles" and the plan commit carried that name in the Branch cell ($0.21).
test("live: the plan stage names the branch of a [ ] row whose Branch cell is a dash, and writes it into the cell", { skip: process.env.ALON_SKILLS_LIVE ? false : "opt-in: ALON_SKILLS_LIVE=1 (one claude -p call on sonnet/low)" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "alon-skills-plan-"));
  const sh = (cmd, ...a) => {
    const r = spawnSync(cmd, a, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `${cmd} ${a.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const files = {
    "TODO_WORKFLOW.md": "# TODO workflow\n\nStatus strings: `[ ]`, `[IN PROGRESS]`, `[FINISHED - PENDING MERGE]`, `[MERGED/DONE]`, `[BLOCKED] <reason>`.\n\n## Phase 1\n\n| # | Task | Architecture Ref | Status | Branch |\n|---|---|---|---|---|\n| P1-01 | Add a slugify helper for article titles, with unit tests | [SoT 2](SOURCE_OF_TRUTH.md#2-slugs) | [ ] | — |\n",
    "SOURCE_OF_TRUTH.md": "# Source of truth\n\n## 1. Invariants\n\n- A slug holds only a-z, 0-9 and single dashes.\n\n## 2. Slugs\n\n`slugify(title)` in `src/slugify.mjs` lower-cases the title and joins its words with dashes.\n",
    "ARCHITECTURE_ROADMAP.md": "# Roadmap\n\nPhase 1: the slug helper.\n",
    "CLAUDE.md": "# Scratch repo\n\n## Commands\n\n| Scope | Install | Test | Lint | Format |\n|---|---|---|---|---|\n| root | (none) | `node --test tests/` | (none) | (none) |\n",
    "docs/handoff.md": "# Build loop log, newest first\n\n## Reusable patterns\n\n- none yet\n",
    "src/.gitkeep": "",
  };
  try {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
    sh("git", "init", "-q", "-b", "main");
    sh("git", "config", "user.name", "scratch");
    sh("git", "config", "user.email", "scratch@example.invalid");
    sh("git", "add", "-A");
    sh("git", "commit", "-q", "-m", "docs: design docs");
    const base = sh("git", "rev-parse", "HEAD");
    const plan = call((await fakeRun({ batchReview: false })).calls, "plan");
    assert.deepEqual([plan.model, plan.effort], ["sonnet", "low"]);
    const r = spawnSync(
      "claude",
      ["-p", "--model", plan.model, "--effort", plan.effort, "--output-format", "json", "--json-schema", JSON.stringify(plan.schema), "--permission-mode", "acceptEdits", "--allowedTools", "Bash,Read,Edit,Write,Grep,Glob", "--max-budget-usd", "1.50", "--plugin-dir", root],
      // The driver's way of naming a stage that runs as its own process, so the guard of this checkout is on.
      { cwd: dir, input: plan.prompt, encoding: "utf8", timeout: 600_000, env: { ...process.env, ALON_SKILLS_GUARD: "1", ALON_SKILLS_STAGE: "plan" } },
    );
    assert.equal(r.status, 0, `claude exited ${r.status}: ${r.stderr || r.stdout}`);
    const out = JSON.parse(r.stdout);
    const a = out.structured_output ?? JSON.parse(String(out.result).replace(/^```(json)?\n|\n```$/g, ""));
    const row = readFileSync(join(dir, "TODO_WORKFLOW.md"), "utf8").split("\n").find((l) => l.startsWith("| P1-01 "));
    console.log(`live plan: ${JSON.stringify({ taskId: a.taskId, branch: a.branch, baseCommit: a.baseCommit, resuming: a.resuming, stopReason: a.stopReason, costUsd: out.total_cost_usd, turns: out.num_turns })}`);
    console.log(`live plan: row after the stage: ${row}`);
    console.log(`live plan: ${sh("git", "log", "-1", "--format=%h %s | %(trailers:key=Build-Loop-Stage,separator=%x2C)")} on ${sh("git", "branch", "--show-current")}`);
    assert.equal(a.taskId, "P1-01");
    assert.equal(a.stopReason, null);
    assert.match(a.branch, /^feature\/p1-01-[a-z0-9]+(-[a-z0-9]+){1,4}$/, "feature/<id>-<2 to 4 word slug>");
    assert.equal(a.baseCommit, base);
    assert.equal(sh("git", "branch", "--show-current"), a.branch);
    const cells = row.split("|").map((c) => c.trim());
    assert.equal(cells[4], "[IN PROGRESS]");
    assert.equal(cells[5].replace(/`/g, ""), a.branch, "the Branch cell carries the derived name");
    assert.equal(sh("git", "status", "--short"), "", "the cell and the state file are committed");
    assert.match(sh("git", "log", "-1", "--format=%B"), /^docs: TODO P1-01 in progress\n\nBuild-Loop-Stage: P1-01 plan$/);
    assert.match(sh("git", "show", "--stat", "--format=", "HEAD"), /TODO_WORKFLOW\.md/);
    const state = JSON.parse(readFileSync(join(dir, ".build-loop", "P1-01.json"), "utf8"));
    assert.equal(state.branch, a.branch);
    assert.ok(existsSync(join(dir, "SOURCE_OF_TRUTH.md")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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

// ---------- resume after a blocked build ----------
// The row's state as an engine run leaves it when its build ends BLOCKED (modelled on another project's row NTF-01, 2026-12-15):
// plan, scout and spec are recorded, build is not.
const BLOCKED_STATE = {
  taskId: "1.1",
  profile: "engine",
  baseCommit: "abc1234",
  branch: "feat/x",
  completedStages: ["plan", "scout", "spec"],
  artifacts: { scout: ".build-loop/1.1/scout.json", spec: ".build-loop/1.1/spec.md", verifyCommands: ["npm run lint"] },
};
const BLOCKED_BUILD = { ok: false, commits: ["a1"], testsPassed: false, lintPassed: true, deviations: [], blockedReason: "the test database holds rows a hand check left" };

test("an engine build that ends BLOCKED keeps the row's state on the branch", async () => {
  const { calls, result } = await fakeRun({ profile: "engine" }, { build: BLOCKED_BUILD });
  assert.equal(result.tasks[0].status, "[BLOCKED]");
  const close = call(calls, "close").prompt;
  assert.match(close, /Keep the loop's resume state: do NOT remove \.build-loop\/1\.1\.json or \.build-loop\/1\.1\./);
  assert.doesNotMatch(close, /git rm -r -q --ignore-unmatch/);
  assert.match(close, /-m "Build-Loop-Stage: 1\.1 close"/);
  assert.match(result.stoppedBecause, /^build blocked on 1\.1: the test database holds rows a hand check left \(state kept on feat\/x: .*task 1\.1 to resume at build\)$/);
  // A light build that blocks has nothing past plan to resume: its close still removes the state.
  const light = await fakeRun({ batchReview: false }, { build: BLOCKED_BUILD });
  assert.equal(light.result.tasks[0].profile, "mechanical");
  assert.match(call(light.calls, "close").prompt, /git rm -r -q --ignore-unmatch \.build-loop\/1\.1\.json \.build-loop\/1\.1/);
  // Any other close of an engine row removes it as before.
  const ok = await fakeRun({ profile: "engine" });
  assert.match(call(ok.calls, "close").prompt, /git rm -r -q --ignore-unmatch \.build-loop\/1\.1\.json \.build-loop\/1\.1/);
});

test("the planner resumes a [BLOCKED] row only when the owner names it by task id", async () => {
  const named = call((await fakeRun({ task: "1.1", profile: "engine" })).calls, "plan").prompt;
  assert.match(named, /because the owner named "1\.1", a Status that starts with "\[BLOCKED\]" on that row is resumable too \(never on another row\)/);
  assert.match(named, /a pending decision \(rule 4 below\) does not stop it/);
  assert.match(named, /its Branch exists locally or on origin/);
  assert.match(named, /git checkout <hash>\^ -- \.build-loop\/<id>\.json/, "a state file an older close removed is restored");
  assert.match(named, /set the row's Status cell to exactly "\[IN PROGRESS\]"/);
  assert.match(named, /-m "docs: TODO <id> in progress again" -m "Build-Loop-Stage: <id> plan"/);
  // The blocked attempt's handoff entry is no longer true: the same commit marks it superseded.
  assert.match(named, /mark the blocked attempt's log entry as superseded[^\n]*append ", superseded: resumed <today, from 'date \+%F'>" to the end of that heading line/);
  assert.match(named, /change nothing else in docs\/handoff\.md, its bullets stay as history/);
  assert.match(named, /for a blocked row, the "## " headings of docs\/handoff\.md/);
  const unnamed = call((await fakeRun({ profile: "engine" })).calls, "plan").prompt;
  assert.doesNotMatch(unnamed, /\[BLOCKED\]" on that row is resumable/);
  assert.doesNotMatch(unnamed, /superseded/);
  assert.match(unnamed, /4\. A BLOCKED row that names a pending decision makes every task whose Architecture Ref depends on it ineligible/);
});

test("a resumed blocked row continues at build, the first stage its state does not record", async () => {
  const { calls, result } = await fakeRun(
    { task: "1.1" },
    { planRow: { resuming: true, completedStages: BLOCKED_STATE.completedStages, artifacts: BLOCKED_STATE.artifacts, storedProfile: BLOCKED_STATE.profile, taskRow: ROW("Rework the scheduling algorithm").replace("[ ]", "[IN PROGRESS]") } },
  );
  assert.deepEqual(stages(calls).slice(0, 3), ["plan", "build", "measure"], "no scout, no spec");
  const build = call(calls, "build").prompt;
  assert.match(build, /Read \.build-loop\/1\.1\/spec\.md first/);
  assert.match(build, /Resumed row: an earlier build attempt may have left commits \("git log --oneline abc1234\.\.HEAD"\) and \.build-loop\/1\.1\/build\.md/);
  assert.match(build, /\): npm run lint\n/, "the recorded verification commands are reused");
  assert.equal(result.tasks[0].status, "[FINISHED - PENDING MERGE]");
  assert.match(call(calls, "close").prompt, /git rm -r -q --ignore-unmatch \.build-loop\/1\.1\.json/, "the close of the resumed run removes the state");
  const fresh = await fakeRun({ profile: "engine" });
  assert.doesNotMatch(call(fresh.calls, "build").prompt, /Resumed row/);
  // The lenses take the earlier attempt's plan and close commits (TODO and handoff edits) as history, not findings.
  for (const c of calls.filter((x) => x.stage === "refute")) {
    assert.match(c.prompt, /the close stage's "docs: TODO 1\.1 blocked" commit \(its TODO note and its docs\/handoff\.md entry\) and the planner's "docs: TODO 1\.1 in progress again" commit/, c.label);
    assert.match(c.prompt, /carries a "Build-Loop-Stage: 1\.1 plan" or "Build-Loop-Stage: 1\.1 close" trailer/, c.label);
    assert.match(c.prompt, /expected, not findings, not "extra" commits, and a superseded handoff entry is not compared with the code as it is now/, c.label);
    assert.match(c.prompt, /change in a commit without one of those two trailers is blocking/, c.label);
    assert.doesNotMatch(c.prompt, /in any other commit is blocking|other than the planner's "in progress" one/, c.label);
  }
  assert.match(calls.find((c) => c.label.startsWith("refute:correctness")).prompt, /edit in a commit that carries no "Build-Loop-Stage: 1\.1 plan" or "Build-Loop-Stage: 1\.1 close" trailer is blocking/);
});

test("the script stays self-contained for the harness", () => {
  assert.doesNotMatch(source, /^(import|export)\s/m);
});

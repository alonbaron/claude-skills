// alon-skills build loop. Runs as /alon-skills:build-loop [N | taskId | {json}] inside a session,
// or one task per fresh `claude -p` process through scripts/autobuild.mjs.
//
// One TODO_WORKFLOW.md row at a time; every stage is a fresh subagent with an empty context. Each row runs on a
// profile (option "profile": auto, the default, classifies the row's Task cell; an explicit profile or "rowProfiles"
// entry always wins). The engine profile is the full pipeline below:
//   plan     -> pick the next eligible "[ ]" row (or resume a stale "[IN PROGRESS]" one), open the branch; a "[ ]" row
//               with an empty or "—" Branch cell gets a derived name (feature/<id>-<2-4 word slug>) written into the
//               cell in the plan commit; a "[BLOCKED]" row is resumed only when the owner names it by task id
//   scout    -> locate files, symbols, tests and doc sections; locations, never contents
//   spec     -> docs first (SoT -> Roadmap -> NN docs), then .build-loop/<id>/spec.md; reads handoff.md's reusable
//               patterns, the doc sections the row names and the scout's locations, and does not explore the repo again
//   research -> verify unfamiliar APIs (skipped when the spec lists none)
//   build    -> implement from the spec, run lint and the affected tests (scripts/affected-tests.mjs, as the light
//               profiles do), micro-commit. No stage runs the repo's whole suite: that is CI's job, the prompts say
//               so and hooks/guard.mjs refuses it
//   measure  -> independent diff stats (size, docs-only, trust-boundary paths)
//   refute   -> parallel lenses try to refute "done"; findings merged by evidence-weighted voting. The correctness
//               lens runs the tests build.md names, the adversary its one new test; neither reruns the suite
//   arbiter  -> only when a finding the fixer disputed comes back
//   fix      -> address blocking findings, at most maxFixRounds
//   verify   -> follow the repo's own .claude/skills/verify/SKILL.md when it has one and behavior or screens changed;
//               every profile runs it, after the last review or fix, and a row that does not pass closes "[BLOCKED]"
//   close    -> the writer of the TODO row's outcome and of docs/handoff.md (log entry and reusable patterns; plan only
//               marks a resumed row's blocked entry superseded); runs on every exit after plan
// Light profiles skip scout, spec and research; the build prompt is a template filled from the row, and the tests run
// are the affected ones (scripts/affected-tests.mjs: exit 0 = the printed commands, which under scope "fallback" are
// the tests the diff touches plus the ones beside each changed source; exit 3 = nothing to pick, lint only, CI covers it):
//   mechanical -> plan, build (opus medium), measure, close (one-line TODO note); reviewed by ONE batch review (opus
//                 high, read-only) after the last row of the run, then ONE fix stage for its blocking findings;
//                 findings it leaves open go to the rows as "Left for batch-review: ..." notes (one close-type stage)
//   docs       -> plan, build (sonnet low, no tests), measure, close; no review
//   fix        -> plan, build (sonnet medium: failing test first), measure, one reviewer (sonnet medium), close
// Under profile auto the plan stage runs on sonnet/low (the "auto" tier); an explicit profile plans on its own tier.
// With engineAlone (autobuild --batch) a session builds several light rows but an engine row only alone (a light row
// that escalates after another row is recorded as escalated and left for the next session).
// Safety valves: a light build that finds DDL, auth/security, token, endpoint or CI work returns escalate and the row
// reruns as engine; a light diff with DDL in a migration or a trust-boundary path gets the engine lenses at once.
// Flow picker (docs/task-profiles.md, "Flow picker"): every row runs on one of two flows. light = the mechanical
// profile (a docs or fix row keeps its own light profile), loop = engine. A row carries its flow as a marker at the
// end of its Task cell, "(flow: light - <reason>)" or "(flow: loop - <reason>)", written at phase planning by
// "scripts/flow.mjs label --write" and flipped by hand. Under profile auto a marker always wins; a row without one
// gets pickFlow()'s answer (the rules block below, which flow.mjs shares): loop for security/auth/permissions, DB
// schema or migrations, data-integrity risk, a large cross-cutting change or new module, vague acceptance criteria
// or a quality-first tag, otherwise light. Under usage pressure (usagePressure, set by autobuild's usage gate) an
// unlabeled row runs light and a loop row is not started. Auto-escalation: a light row whose blocking batch-review
// finding the one fix stage leaves open, or whose CI failed twice ("flow.mjs ci-fail <id>", called by the ship
// step), is relabeled "(flow: loop - escalated: ...)" and set back to "[IN PROGRESS]"; the next run builds it on engine.
// Resume: every stage that changes anything ends with a commit carrying "Build-Loop-Stage: <id> <stage>" and updates
// the tracked .build-loop/<id>.json on the feature branch (pushed after each stage when origin exists and
// pushEachStage is on), so a fresh clone of the pushed branch continues from the first incomplete stage. Close
// deletes the state in its final commit, except when an engine build ends BLOCKED, or the tests or the verify skill
// failed on any profile: that row keeps its state on the branch, and running the loop with its task id flips it back to "[IN PROGRESS]" and continues at the first stage not
// recorded complete. That plan commit also marks the blocked attempt's docs/handoff.md entry "superseded: resumed
// <date>", and the lenses take the plan and close commits of the row's earlier attempt as history, not findings. PRs for these branches merge with merge commits only: gh pr merge <N> --merge.
// Repo contract (the architect skill's templates carry all of it): TODO_WORKFLOW.md with the five status
// strings, SOURCE_OF_TRUTH.md, a "## Commands" table in CLAUDE.md, "Left for <id>: ..." notes, docs/handoff.md.
// State between runs lives in the repo (TODO_WORKFLOW.md, docs/handoff.md, .build-loop/ on the branch), never in chat.
// In-session caveat (measured 2026-10-04, CLI 2.1.289): the Workflow harness hands every subagent the user prompt
// that started the turn, verbatim and above this script's text. A chat message such as "wait for my approval"
// therefore reaches the planner and stops the run; a turn started by a task notification relays nothing. The
// headless driver is unaffected: its prompt is the driver's own.

export const meta = {
  name: "build-loop",
  description:
    "Unattended build loop over TODO_WORKFLOW.md: plan, scout, spec docs-first, build, refute with parallel lenses, fix, close; profiles (engine, mechanical, docs, fix) pick the stages per row",
  whenToUse:
    "When the next TODO_WORKFLOW.md rows should be built without supervision in a repo that has the architect doc set. /alon-skills:build-loop [maxTasks | taskId | {json}], e.g. {\"profile\":\"mechanical\"} or {\"rowProfiles\":{\"P7-18\":\"docs\"}}",
  phases: [
    { title: "Plan", detail: "pick the next eligible TODO row or resume a stale one; open the branch" },
    { title: "Scout", detail: "locate files, symbols, tests and doc sections" },
    { title: "Spec", detail: "update docs first, then write spec.md" },
    { title: "Research", detail: "verify unfamiliar APIs (skipped when none)" },
    { title: "Build", detail: "implement from the spec with tests and micro-commits" },
    { title: "Measure", detail: "independent diff stats for lens gating" },
    { title: "Refute", detail: "parallel lenses try to refute the build; evidence-weighted merge" },
    { title: "Arbiter", detail: "rules on findings the fixer disputed that came back" },
    { title: "Fix", detail: "address blocking findings, bounded rounds" },
    { title: "Verify", detail: "run the repo's own verify skill when behavior or screens changed (skipped when it has none)" },
    { title: "Close", detail: "TODO row and docs/handoff.md, sole writer" },
    { title: "Review", detail: "light rows: one batch review at the end of the run (or the fix profile's one reviewer)" },
  ],
};

// ---------- arguments ----------
const opts = {
  maxTasks: 3,
  task: null,
  models: {},
  efforts: {},
  profile: "auto", // auto | engine | mechanical | docs | fix
  rowProfiles: {}, // {"P7-18": "mechanical"}: beats every other choice for that row
  batchReview: true, // mechanical rows share one review at the end of the run instead of a per-row review
  pushEachStage: true, // push the feature branch after each stage commit when a remote named origin exists
  // A session that may build several rows (scripts/autobuild.mjs --batch) keeps engine rows alone: an engine row
  // picked after another row is left for the next session (its plan is committed, so that session resumes it), and
  // the session ends after an engine row.
  engineAlone: false,
  // Where the stages find scripts/affected-tests.mjs. scripts/autobuild.mjs passes its own plugin root. When nothing
  // passes it (an in-session /alon-skills:build-loop run), the light prompts tell the stage to look under
  // ~/.claude/plugins/cache/*/alon-skills/*/ (the versioned install path) and, failing that, to run only the test
  // files the diff adds or changes.
  pluginRoot: null,
  // Set by scripts/autobuild.mjs (a one-line reason) when the 5-hour usage window has room for a light session but
  // not for a loop one: a row with no flow label runs light, and a loop row is not started (docs/task-profiles.md,
  // "Flow picker").
  usagePressure: null,
  dryRun: false,
  maxFixRounds: 2,
  skipLenses: [],
  scratch: ".claude/scratch/build-loop",
};
if (typeof args === "string" && args.trim()) {
  const a = args.trim();
  if (/^\d+$/.test(a)) opts.maxTasks = Number(a);
  else if (a.startsWith("{")) {
    try {
      Object.assign(opts, JSON.parse(a));
    } catch {
      log(`ignoring unparsable JSON args: ${a}`);
    }
  } else {
    // Any other string is a task id; no numbering scheme is assumed.
    opts.task = a;
    opts.maxTasks = 1;
  }
} else if (args && typeof args === "object") {
  Object.assign(opts, args);
}
if (opts.task && !(args && typeof args === "object" && "maxTasks" in args)) opts.maxTasks = 1;
opts.scratch = String(opts.scratch).replace(/\/+$/, "");

// Model tiers. Aliases, not pinned IDs, so each stage follows the newest model of its tier
// (measured 2026-11-11 and again 2026-11-12 on CLI 2.1.322: fable = Fable 5.2, opus = Opus 5.5, sonnet = Sonnet 5.5, haiku = Haiku 5.5,
// all four recording the effort they ran at; on 2026-10-12, CLI 2.1.296, fable resolved to Fable 5.1, and on
// 2026-09-29, CLI 2.1.284, haiku still resolved to Haiku 4.5, which takes no effort).
//   fable  - the decisions everything downstream inherits: which row, what "done" means, who is right in a dispute
//   opus   - engine builds, deep review and repair: invariants, what the spec missed, fixing what the builder got wrong
//   sonnet - volume work: light builds, broad review lenses, research, bookkeeping
//   haiku  - mechanical reads: locating files, counting the diff
// Override per stage with {"models":{"build":"opus"}} (in-session) or the driver's config file. Flat keys apply to
// the engine profile; a nested key applies to its profile: {"models":{"mechanical":{"build":"sonnet"}}}.
// {"efforts":{...}} takes the same two shapes. "batch" holds the end-of-run review, its fix stage and the note-writing
// close; "auto" holds the plan stage of a run whose profile is auto: {"models":{"auto":{"plan":"opus"}}}. The flat
// "plan" key applies to the auto tier as well (a nested "auto" key beats it), so a flat plan override keeps working.
const PROFILES = {
  engine: {
    models: {
      plan: "fable",
      scout: "haiku",
      spec: "fable",
      research: "sonnet",
      build: "opus",
      measure: "haiku",
      refute: "sonnet", // breadth lenses: correctness, acceptance, security, adversary
      invariants: "opus",
      critic: "opus",
      arbiter: "fable",
      fix: "opus",
      close: "sonnet",
    },
    efforts: {
      plan: "high",
      scout: "low",
      // medium, a prior not yet measured: the one logged spec at high took 8 min and 4.2M input tokens of a 7.6M
      // session (another project's row NTF-01, 2026-12-15), most of it reading the repo a second time after the scout.
      spec: "medium",
      research: "medium",
      build: "medium",
      measure: "low",
      refute: "medium",
      invariants: "high",
      critic: "high",
      arbiter: "high",
      fix: "high",
      close: "low",
    },
  },
  // Light profiles: no scout, spec or research; the build prompt is a template filled from the TODO row.
  mechanical: {
    models: { plan: "sonnet", build: "opus", measure: "haiku", close: "haiku" },
    efforts: { plan: "low", build: "medium", measure: "low", close: "low" },
  },
  docs: {
    models: { plan: "sonnet", build: "sonnet", measure: "haiku", close: "haiku" },
    efforts: { plan: "low", build: "low", measure: "low", close: "low" },
  },
  fix: {
    // review: the one reviewer; fix: the single repair stage that runs only when that reviewer blocks.
    models: { plan: "sonnet", build: "sonnet", measure: "haiku", review: "sonnet", fix: "sonnet", close: "haiku" },
    efforts: { plan: "low", build: "medium", measure: "low", review: "medium", fix: "medium", close: "low" },
  },
  batch: {
    // close: the one close-type stage that writes "Left for batch-review" notes when findings stay unfixed.
    models: { review: "opus", fix: "sonnet", close: "haiku" },
    efforts: { review: "high", fix: "medium", close: "low" },
  },
  // The plan stage under profile "auto": picking a row, opening its branch and returning the row text is mechanical
  // work, and the row's profile is unknown until plan returns. An explicit profile plans on that profile's tier.
  auto: {
    models: { plan: "sonnet" },
    efforts: { plan: "low" },
  },
  // The verify stage follows the target repo's own verify skill, on one tier for every profile: {"models":{"verify":"opus"}}.
  verify: { models: { verify: "sonnet" }, efforts: { verify: "medium" } },
};
const PROFILE_NAMES = ["engine", "mechanical", "docs", "fix"];
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
function tableFor(kind, profile) {
  const src = isObj(opts[kind]) ? opts[kind] : {};
  // Flat keys are engine's; the auto tier takes the flat "plan" key too, so an existing {"models":{"plan":...}} still
  // moves the plan stage under the default profile. A nested key beats both.
  const flatOk = (k) => profile === "engine" || (profile === "auto" && k === "plan") || (profile === "verify" && k === "verify");
  const flat = Object.fromEntries(Object.entries(src).filter(([k, v]) => typeof v === "string" && flatOk(k)));
  return Object.assign({}, PROFILES[profile][kind], flat, isObj(src[profile]) ? src[profile] : {});
}
const MODELS = Object.fromEntries(Object.keys(PROFILES).map((p) => [p, tableFor("models", p)]));
const EFFORTS = Object.fromEntries(Object.keys(PROFILES).map((p) => [p, tableFor("efforts", p)]));
const M = MODELS.engine;
const E = EFFORTS.engine;
if (opts.profile !== "auto" && !PROFILE_NAMES.includes(opts.profile)) {
  log(`unknown profile "${opts.profile}"; using auto`);
  opts.profile = "auto";
}
if (!isObj(opts.rowProfiles)) opts.rowProfiles = {};
const MAX_FIX_ROUNDS = Number(opts.maxFixRounds) >= 0 ? Number(opts.maxFixRounds) : 2;
const SKIP = new Set(Array.isArray(opts.skipLenses) ? opts.skipLenses : []);
// Token gates, only enforced when the session set a budget target (budget.total).
const MIN_BUDGET_PER_TASK = 150_000; // plan through close, one fix round, no research
const TAIL_BUDGET = 100_000; // build + measure + refute + fix + close; checked again right before build

const scratchDir = (id) => `${opts.scratch}/${id}`;
// Resume state is TRACKED on the feature branch, so a fresh clone of the pushed branch can continue the row:
// .build-loop/<id>.json = {taskId, profile, baseCommit, branch, completedStages, artifacts, escalated?}, small
// artifacts (spec.md, build.md, research.md, scout.json) beside it in .build-loop/<id>/. Every stage that changes
// anything ends with a commit carrying the trailer "Build-Loop-Stage: <id> <stage>". Close deletes both in its final
// commit, so the state never reaches main. <scratch>/<id>/ keeps only throwaway files (the base-check worktree).
const STATE_DIR = ".build-loop";
const statePath = (id) => `${STATE_DIR}/${id}.json`;
const stateDir = (id) => `${STATE_DIR}/${id}`;
const VERIFY_SKILL = ".claude/skills/verify/SKILL.md"; // in the target repo
const VERIFY_DIR = VERIFY_SKILL.replace(/\/[^/]+$/, "");
const EXCLUDE_STATE = `":(exclude)${STATE_DIR}"`;
const STATUS = {
  todo: "[ ]",
  inProgress: "[IN PROGRESS]",
  finished: "[FINISHED - PENDING MERGE]",
  done: "[MERGED/DONE]",
  blocked: "[BLOCKED]",
};

// ---------- shared prefix: identical first block in every stage prompt so the prompt cache is shared ----------
const COMMON = `You are one stage of an unattended build loop. The repo root is the working directory.
- Commands (install, test, lint, format) come from the "## Commands" table in CLAUDE.md, which is already in your context; the planner copied them into the stage inputs below. Never invent a package manager, a test filter, or a script name that the table does not show.
- Doc system: SOURCE_OF_TRUTH.md (apex truth), ARCHITECTURE_ROADMAP.md, docs/architecture/NN-*.md (modular details), TODO_WORKFLOW.md (task rows: # | Task | Architecture Ref | Status | Branch), docs/handoff.md (a "## Reusable patterns" section, then a newest-first log). Status strings, exact: "[ ]", "[IN PROGRESS]", "[FINISHED - PENDING MERGE]", "[MERGED/DONE]", "[BLOCKED] <reason>".
- Git: never commit to main, never force-push, never delete branches, never skip hooks. Commit as the repo owner only: no Co-Authored-By trailer, no AI mention in messages.
- Do not invoke skills, do not spawn subagents. Keep each shell command short.
- Throwaway files for this task live under <scratch>/<taskId>/ (create the directory when you write there). The loop's tracked state lives on the branch: .build-loop/<taskId>.json, with its artifacts (spec.md, build.md) in .build-loop/<taskId>/.
- Your final message is machine-read. Return only the structured object; no prose around it.`;
// Stages that run the affected tests only (every light stage, and engine's build, refute and fix) get a prefix
// without the rule against test filters; engine's plan, scout, spec, research, measure, arbiter and close keep it.
const NO_FILTER_RULE = "Never invent a package manager, a test filter, or a script name that the table does not show.";
const COMMON_LIGHT = COMMON.replace(
  NO_FILTER_RULE,
  "Never invent a package manager or a script name that the table does not show. Narrowing the test command to the affected tests that scripts/affected-tests.mjs prints is expected.",
);

// ---------- schemas ----------
const STR_ARR = { type: "array", items: { type: "string" } };
const PLAN_SCHEMA = {
  type: "object",
  properties: {
    taskId: { type: ["string", "null"] },
    taskRow: { type: "string", description: "the full TODO table row, verbatim, with its flow marker when it has one" },
    flowLabel: { type: ["string", "null"], description: 'the row\'s flow marker copied verbatim, e.g. "(flow: light - small, follows the V12 template pattern)"; null when the row has none' },
    branch: { type: "string" },
    baseCommit: { type: "string", description: "git rev-parse HEAD before any edit (or the stored one when resuming)" },
    docsToRead: STR_ARR,
    leftForThisTask: STR_ARR,
    commands: {
      type: "object",
      properties: {
        install: { type: ["string", "null"] },
        test: { type: ["string", "null"] },
        lint: { type: ["string", "null"] },
        format: { type: ["string", "null"] },
        notes: { type: ["string", "null"] },
      },
      required: ["test"],
    },
    resuming: { type: "boolean" },
    completedStages: { ...STR_ARR, description: "resuming: the state file's completedStages (or the stages its Build-Loop-Stage trailers name)" },
    artifacts: { type: "object", description: "resuming: the state file's artifacts object, verbatim" },
    storedProfile: { type: ["string", "null"], description: "resuming: the state file's profile" },
    escalated: { type: ["string", "null"], description: "resuming: the state file's escalated reason" },
    verifySkill: { type: ["string", "null"], description: `"${VERIFY_SKILL}" when the row's branch has that file, else null` },
    pushError: { type: ["string", "null"] },
    stopReason: { type: ["string", "null"] },
    staleBlocked: {
      type: ["object", "null"],
      properties: { taskId: { type: "string" }, reason: { type: "string" }, branch: { type: ["string", "null"] } },
      required: ["taskId", "reason"],
    },
  },
  required: ["taskId", "stopReason", "staleBlocked", "resuming", "verifySkill"],
};
const SCOUT_SCHEMA = {
  type: "object",
  properties: {
    files: {
      type: "array",
      items: {
        type: "object",
        properties: {
          path: { type: "string" },
          why: { type: "string" },
          symbols: STR_ARR,
          scope: { type: "string", enum: ["modify", "create", "reuse", "read"] },
        },
        required: ["path", "why"],
      },
    },
    tests: STR_ARR,
    docSections: {
      type: "array",
      items: {
        type: "object",
        properties: { path: { type: "string" }, heading: { type: "string" }, lines: { type: "string" } },
        required: ["path", "heading"],
      },
    },
    notes: { type: "array", items: { type: "string" }, maxItems: 8 },
  },
  required: ["files", "tests", "docSections"],
};
const SPEC_SCHEMA = {
  type: "object",
  properties: {
    specPath: { type: "string" },
    docsChanged: STR_ARR,
    unverifiedApis: STR_ARR,
    verifyCommands: { type: "array", items: { type: "string" }, description: "literal shell strings the builder must run" },
    stopReason: { type: ["string", "null"] },
  },
  required: ["specPath", "unverifiedApis", "verifyCommands", "stopReason"],
};
const RESEARCH_SCHEMA = {
  type: "object",
  properties: { researchPath: { type: "string" }, unverifiedRemaining: STR_ARR },
  required: ["researchPath", "unverifiedRemaining"],
};
const BUILD_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    commits: STR_ARR,
    testsPassed: { type: "boolean" },
    failingTests: { ...STR_ARR, description: "each test that failed, by file and test name; [] when none failed or none ran" },
    lintPassed: { type: "boolean" },
    deviations: { type: "array", items: { type: "string" }, maxItems: 10 },
    blockedReason: { type: ["string", "null"] },
  },
  required: ["ok", "commits", "testsPassed", "lintPassed", "deviations", "blockedReason"],
};
const MEASURE_SCHEMA = {
  type: "object",
  properties: {
    filesChanged: { type: "integer" },
    linesChanged: { type: "integer" },
    docsOnly: { type: "boolean" },
    behaviorChanged: { type: "boolean" },
    touchesTrustBoundary: { type: "boolean" },
    trustPaths: STR_ARR,
    languages: STR_ARR,
  },
  required: ["filesChanged", "linesChanged", "docsOnly", "behaviorChanged", "touchesTrustBoundary"],
};
const FINDING = {
  type: "object",
  properties: {
    file: { type: "string" },
    line: { type: ["integer", "null"] },
    issue: { type: "string" },
    fix: { type: "string" },
  },
  required: ["file", "issue", "fix"],
};
const REFUTE_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["pass", "fail"] },
    testsRan: { type: "boolean" },
    baseCheck: {
      type: "string",
      enum: ["fails-on-base", "passes-on-base", "not-run", "not-a-bug-fix"],
      description: "correctness lens only: did the bug-fix row's new test fail on the base commit",
    },
    blocking: { type: "array", items: FINDING, maxItems: 8 },
    advisory: { type: "array", items: FINDING, maxItems: 6 },
  },
  required: ["verdict", "testsRan", "blocking", "advisory"],
};
const ARBITER_SCHEMA = {
  type: "object",
  properties: {
    rulings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          ruling: { type: "string", enum: ["upheld", "dismissed"] },
          reason: { type: "string" },
        },
        required: ["key", "ruling", "reason"],
      },
    },
  },
  required: ["rulings"],
};
const FIX_SCHEMA = {
  type: "object",
  properties: {
    fixed: STR_ARR,
    notFixed: {
      type: "array",
      items: {
        type: "object",
        properties: { key: { type: "string" }, reason: { type: "string" } },
        required: ["key", "reason"],
      },
    },
    commits: STR_ARR,
    testsPassed: { type: "boolean", description: "the tests exited 0 after the fixes" },
  },
  required: ["fixed", "notFixed", "commits"],
};
const VERIFY_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["pass", "fail"] },
    ran: { ...STR_ARR, description: "each check of the verify skill that ran, with what you saw" },
    failures: { type: "array", items: { type: "string" }, maxItems: 8, description: "one line per check that failed or could not run; [] on pass" },
    skipped: { ...STR_ARR, description: "steps of the skill that do not apply to this diff, with the reason" },
  },
  required: ["verdict", "ran", "failures", "skipped"],
};
const CLOSE_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    commit: { type: ["string", "null"], description: "short hash printed by git log -1 --format=%h after the commit returned; null when nothing was committed" },
  },
  required: ["ok"],
};
const PUSH_ERROR = { type: ["string", "null"], description: "first line of a failed checkpoint push; null when it pushed, or there was no origin" };
for (const s of [SCOUT_SCHEMA, SPEC_SCHEMA, RESEARCH_SCHEMA, BUILD_SCHEMA, MEASURE_SCHEMA, FIX_SCHEMA, VERIFY_SCHEMA, CLOSE_SCHEMA]) s.properties.pushError = PUSH_ERROR;
const LIGHT_BUILD_SCHEMA = {
  ...BUILD_SCHEMA,
  properties: {
    ...BUILD_SCHEMA.properties,
    escalate: { type: "boolean", description: "true when the row needs the engine profile; nothing was edited" },
    escalateReason: { type: ["string", "null"] },
  },
};
const LIGHT_MEASURE_SCHEMA = {
  ...MEASURE_SCHEMA,
  properties: { ...MEASURE_SCHEMA.properties, ddlFiles: { ...STR_ARR, description: "migration files whose added lines carry DDL" } },
};
const ROW_FINDING = { ...FINDING, properties: { ...FINDING.properties, taskId: { type: "string" } }, required: [...FINDING.required, "taskId"] };
const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["pass", "fail"] },
    blocking: { type: "array", items: ROW_FINDING, maxItems: 12 },
    advisory: { type: "array", items: ROW_FINDING, maxItems: 8 },
    pushError: PUSH_ERROR,
  },
  required: ["verdict", "blocking", "advisory"],
};
const LIGHT_FIX_SCHEMA = {
  ...FIX_SCHEMA,
  properties: { ...FIX_SCHEMA.properties, testsPassed: { type: "boolean", description: "the affected tests exited 0 after the fixes" } },
  required: [...FIX_SCHEMA.required, "testsPassed"],
};

// ---------- helpers ----------
// Read-only stages get one retry when the agent dies (a transient API error mid-response was observed
// to null a finished scout). Stages with side effects (plan, build, fix, close, adversary) never retry.
async function retryOnce(label, run) {
  const first = await run();
  if (first) return first;
  log(`${label} returned nothing; retrying once`);
  return run();
}
const findingKey = (f) => `${f.file}:${f.line == null ? "-" : f.line}`;
// One finding, not one location: two lenses can raise different problems at the same file:line.
const findingId = (f) => findingKey(f) + "|" + String(f.issue || "").slice(0, 40).toLowerCase();
const fmtFinding = (f, i) => `${i + 1}. [${findingKey(f)}] ${f.issue} -> ${f.fix}`;
const fmtCommands = (c) =>
  ["install", "test", "lint", "format"]
    .map((k) => `${k}: ${c && c[k] ? c[k] : "(none)"}`)
    .concat(c && c.notes ? [`notes: ${c.notes}`] : [])
    .join("; ");

const BEHAVIOR_RULE = `behaviorChanged: false only when every changed path is documentation (markdown or a file under docs/, but not markdown the product loads or shows: a skill, a prompt, a content page) or a test (named *.test.*, *.spec.*, *Test.*, *Tests.*, test_* or *_test.*, or a helper or fixture beside such files; a page or route of the app under a directory named test is not one); true otherwise, and true when unsure.`;

// ---------- checkpoints: resume from the branch ----------
const trailer = (id, stage) => `Build-Loop-Stage: ${id} ${stage}`;
const commitWithTrailer = (subject, id, stage) => `git commit -m "${subject}" -m "${trailer(id, stage)}"`;
const pushText = (branch) =>
  opts.pushEachStage
    ? `Then, when "git remote" lists origin, run "git push -u origin ${branch}" (never --force, never another branch). A failed push is not fatal: put its first error line in pushError and finish normally.`
    : "Do not push.";
// The last step of every stage that changes anything (and of the read-only scout and measure, whose answers a
// resumed run reuses). Parallel refute lenses and the arbiter skip it: review rounds restart on resume, and
// several lenses writing one state file at once would collide.
function checkpoint(p, stage, artifacts = "") {
  const id = p.taskId;
  return `Checkpoint, your last step: update ${statePath(id)} (create ${STATE_DIR}/ when missing). Keep every field it already has; set taskId "${id}", profile "${p.profile || "engine"}", baseCommit "${p.baseCommit}", branch "${p.branch}"${p.escalated ? `, escalated ${JSON.stringify(p.escalated)}` : ""}; append "${stage}" to completedStages unless it is already there${artifacts ? `; in artifacts set ${artifacts}` : ""}. Then "git add ${STATE_DIR}" and commit: ${commitWithTrailer(`chore(build-loop): ${id} ${stage} done`, id, stage)} (the second -m is the trailer a resumed run reads). ${pushText(p.branch)}`;
}
const pluginScript = (name, otherwise) =>
  opts.pluginRoot
    ? `node "${String(opts.pluginRoot).replace(/\\/g, "/").replace(/\/+$/, "")}/scripts/${name}"`
    : `node "<plugin>/scripts/${name}" (<plugin> is the alon-skills plugin root; none was passed, so take the newest ~/.claude/plugins/cache/*/alon-skills/*/ that holds scripts/${name}; if none exists, ${otherwise})`;
const affectedCommand = () => pluginScript("affected-tests.mjs", "run only the test files the diff adds or changes, by name");
// The one test rule of every stage. No exit code of affected-tests.mjs means "run the whole suite": on 2026-12-15
// (another project's row NTF-01) exit 3 still did, and the builder and two refute lenses each ran all 912 backend tests.
const NO_FULL_SUITE = "Never run the repo's whole test suite (the test command with no class or file named): that is CI's job, and the loop's guard refuses the command.";
const affectedText = (p, base = p.baseCommit) =>
  `Affected tests: run ${affectedCommand()} --base ${base}. Exit 0: run each command it printed, literally, and no other test. When its stderr starts with "affected-tests: fallback", some changed file has no test mapped to it by name, so the commands hold the tests the diff adds or changes plus the tests beside each changed source (a JVM class's package, the nearest test dir elsewhere); that is the whole local scope, and the files it names as left to CI stay with CI. Exit 3 (nothing can be picked locally): run no tests, only lint. Exit 4 (docs only, nothing testable): run no tests. Any other exit: run no tests and report the exit code. ${NO_FULL_SUITE} Report exactly which tests ran: the test classes or files and how many tests they ran; when none ran, say so and that CI covers it.`;
// Engine verification: lint and format from the spec or the Commands table, then the tests. The build picks them with
// affected-tests.mjs. The review side (the correctness lens, fix) does not pick again and does not rerun the suite: it
// runs the tests the build report names, plus what it adds itself. A light row that reached the engine lenses has no
// build report, so its review side picks the affected tests as the build did.
function engineVerify(p, sp, role = "build") {
  const c = p.commands || {};
  const lint = sp.verifyCommands.length ? sp.verifyCommands.join(" && ") : ["lint", "format"].map((k) => `${k}: ${c[k] || "(none)"}`).join("; ");
  const lintLine = `Lint and format (run literally; an entry that is the repo's full test command is not run as written, the tests are chosen below): ${lint}${c.notes ? `; notes: ${c.notes}` : ""}`;
  const keep = "Keep the wrapper, directory or environment that the Commands notes require around a narrowed command.";
  if (role === "build" || sp.light)
    return `${lintLine}
${affectedText(p)} Every test file this task created or changed must be among the tests that ran: if the printed commands leave one out, run it by name in the same form. ${keep} When no test ran (exit 3 or 4), testsPassed is true.`;
  return `${lintLine}
Tests: do not rerun the suite and do not pick the tests again. Run only the tests named in the build report (${stateDir(p.taskId)}/build.md lists the test classes or files that ran; use the same narrowed command form) plus any test you add or change yourself${role === "fix" ? ", the adversarial lens's test included" : ""}. ${keep} ${NO_FULL_SUITE} Only when build.md names no narrowed test (an older report that ran the whole suite, or none at all), pick them as the build should have. ${affectedText(p)}`;
}

// ---------- profile choice ----------
// >>> flow rules. Everything down to the "<<< flow rules" line is pure (no opts, no agent, no log) and must stay
// self-contained: scripts/flow.mjs evaluates this block as it stands, so the keyword tables and the flow picker
// exist once, here.
// The classifier reads the Task cell of the TODO row (the Architecture Ref cell links docs/*.md on every row, so the
// whole row would look like docs). Any risk word sends the row to engine.
const RISK = [
  ["DDL", /\b(create|alter|drop)\s+(table|index|view|schema|column|constraint)\b|\b(add|drop|rename)\s+(a\s+|the\s+|new\s+)?columns?\b|\bindex(es)?\b|\bconstraints?\b|\bschemas?\b|\bddl\b|\b(foreign|primary)\s+key\b|\bcolumns?\b|\btables?\b/i],
  ["auth", /\bo?auth(n|z|entication|enticate|orization|orize|2)?\b|\bjwt\b|\bx?csrf\b|\bsso\b|\bsaml\b|\bsign[\s-]?up\b|\bregist(er|ration)\b|\blog\s?in\b|\blogout\b|\bsign[\s-]?in\b|\bsessions?\b|\bcookies?\b|\btokens?\b|\bsecrets?\b|\bpasswords?\b|\bcredentials?\b|\bpermissions?\b|\broles?\b|\brbac\b/i],
  ["security", /\bcrypto(graphy)?\b|\b(en|de)crypt(ion|s|ed)?\b|\bsecurity\b|\bcors\b/i],
  ["payment/upload", /\bpayments?\b|\bbilling\b|\buploads?\b|\bwebhooks?\b/i],
  ["endpoint", /\bendpoints?\b|\broutes?\b|\bapi\b/i],
  ["CI", /\bci\b|\bworkflows?\b|\bgithub actions\b|\bpipelines?\b|\.github\b/i],
  ["dependency", /\bdependenc(y|ies)\b|\bupgrade[sd]?\b|\bbump(s|ed)?\b|\bstack\b|\blockfile\b|\bpackage\.json\b|\bpom\.xml\b|\bbuild\.gradle\b/i],
];
// A migration row that names any schema verb or object is engine, even when it also inserts or updates data.
const MIGRATION_DDL = /\b(alter|add|drop|create|rename)\b|\bnot\s+null\b|\bnullable\b|\bunique\b|\bcolumns?\b|\btables?\b/i;
const MIGRATION = /\bmigrations?\b|\bflyway\b|\bliquibase\b/i;
const DATA_ONLY = /\bseed(s|ed|ing)?\b|\btemplates?\b|\breference\s+data\b|\blookup\b|\binserts?\b|\bupdates?\s+(of\s+)?(the\s+)?(existing\s+)?rows\b|\bfixtures?\b|\bdata[\s-]only\b/i;
const DOCS = /\breadme\b|\bdocs?\b|\bdocumentation\b|\bwording\b|\btypos?\b|\bcomments?\b|\bchangelog\b|\.md\b/i;
const CODE = /\bcode\b|\bfunctions?\b|\bclass(es)?\b|\bmethods?\b|\bcomponents?\b|\btests?\b|\bservices?\b|\bmodules?\b|\bquery\b|\bscreens?\b|\bpages?\b|\bbuttons?\b|\bforms?\b|\bfields?\b|\bconfig\b|\.(ts|tsx|js|jsx|mjs|java|kt|py|sql|go|rs|cs)\b/i;
const FIX = /\bfix(es|ed|ing)?\b|\bbugs?\b|\bregressions?\b|\bfailing\b|\bbroken\b|\bcrash(es)?\b/i;
const MECHANICAL = /\btemplates?\b|\bforms?\b|\bseed(s|ed|ing)?\b|\bcopy\b|\btext\b|\blabels?\b|\bwording\b|\bconfig(uration)?\s+values?\b|\bsettings?\b|\btranslations?\b|\bi18n\b|\bstrings?\b|\bplaceholders?\b|\btooltips?\b|\bmessages?\b|\btitles?\b|\bicons?\b|\bcolou?rs?\b|\bstyles?\b|\bcss\b|\bfixtures?\b|\breference\s+data\b|\blookup\b/i;

// The flow label: a marker at the end of a row's Task cell, written by scripts/flow.mjs and flipped by hand.
//   (flow: light - small, follows the V12 template pattern)      (flow: loop - security/auth/permissions: auth word "session")
// Syntax: "(flow: " + light|loop + an optional " - <one-line reason>" + ")". The reason holds no "(", ")" or "|".
// A light row that failed CI once carries the count at the end of its reason: "; ci-fail 1".
const FLOW_LABEL = /\(\s*flow:\s*(light|loop)\b\s*(?:[-–—:,]\s*([^()|]*?))?\s*\)/i;
function parseFlowLabel(rowText) {
  const m = FLOW_LABEL.exec(String(rowText || ""));
  if (!m) return null;
  const reason = (m[2] || "").trim();
  const ci = /(?:^|;)\s*ci-fail\s+(\d+)$/i.exec(reason);
  return { flow: m[1].toLowerCase(), reason: ci ? reason.slice(0, ci.index).trim() : reason, ciFails: ci ? Number(ci[1]) : 0 };
}
const stripFlowLabel = (text) => String(text || "").replace(new RegExp(FLOW_LABEL.source, "gi"), "").replace(/[ \t]{2,}/g, " ");

function tableCell(rowText, n) {
  const t = String(rowText || "");
  if (!/^\s*\|/.test(t)) return n === 2 ? t : "";
  const cells = t.split("|").map((c) => c.trim());
  return cells.length >= 4 ? cells[n] || "" : n === 2 ? t : ""; // "", "#", "Task", "Architecture Ref", ...
}
const taskCell = (rowText) => tableCell(rowText, 2);
// rule: the RISK name that fired, "migration", "data-only", "docs", "fix", "mechanical" or "none"; hit: the word.
function classifyRow(rowText) {
  const text = stripFlowLabel(taskCell(rowText));
  for (const [name, re] of RISK) {
    const hit = text.match(re);
    if (hit) return { profile: "engine", rule: name, hit: hit[0], why: `${name} word "${hit[0]}"` };
  }
  if (MIGRATION.test(text)) {
    const ddl = text.match(MIGRATION_DDL);
    if (ddl) return { profile: "engine", rule: "migration", hit: ddl[0], why: `migration with a schema word ("${ddl[0]}")` };
    const d = text.match(DATA_ONLY);
    return d
      ? { profile: "mechanical", rule: "data-only", hit: d[0], why: `data-only migration ("${d[0]}")` }
      : { profile: "engine", rule: "migration", hit: "migration", why: "migration with no data-only qualifier" };
  }
  if (DOCS.test(text) && !CODE.test(text)) return { profile: "docs", rule: "docs", hit: text.match(DOCS)[0], why: `docs-only row ("${text.match(DOCS)[0]}")` };
  const f = text.match(FIX);
  if (f) return { profile: "fix", rule: "fix", hit: f[0], why: `bug-fix row ("${f[0]}")` };
  const m = text.match(MECHANICAL);
  if (m) return { profile: "mechanical", rule: "mechanical", hit: m[0], why: `mechanical row ("${m[0]}")` };
  return { profile: "engine", rule: "none", hit: "", why: "no rule matched (unknown -> engine)" };
}

// The flow picker: "loop" (the engine profile) when a rule below fires, otherwise "light" (the mechanical profile; a
// row the classifier calls docs or fix keeps that profile). It reads the Task cell, the Architecture Ref cell and the
// row's tags, and every answer names the rule that fired. The RISK table above is reused whole: its endpoint, CI and
// dependency words stay loop, because a light build that meets them escalates anyway (ESCALATE_RULE).
const LOOP_RULE = {
  DDL: "DB schema or migration",
  migration: "DB schema or migration",
  auth: "security/auth/permissions",
  security: "security/auth/permissions",
  "payment/upload": "security/auth/permissions",
  endpoint: "API, CI or dependency change",
  CI: "API, CI or dependency change",
  dependency: "API, CI or dependency change",
};
const LIGHT_RULE = { "data-only": "data-only migration", docs: "docs-only", fix: "small bug fix", mechanical: "small, follows an existing pattern" };
const QUALITY_TAG = /\bquality[\s-]first\b|\[quality\]/i;
const DATA_RISK = /\bdata[\s-]integrity\b|\bdata\s+(loss|repair|correction)\b|\bbackfill(s|ed|ing)?\b|\bde-?dup(e|es|ed|licat\w*)\b|\bpurg(e|es|ed|ing)\b|\btruncat(e|es|ed|ing)\b|\bcascad(e|es|ed|ing)\b|\b(hard|soft)[\s-]delet\w+\b|\bdelet(e|es|ed|ing|ion)\s+(of\s+)?((all|every|existing|old|stale|the|user|patient)\s+)*(rows?|records?|data|accounts?|history)\b|\btransaction(s|al)?\b|\bconcurren(t|cy)\b|\brace\s+conditions?\b|\bidempoten\w+\b|\breconcil\w+\b/i;
const LARGE = /\bcross[\s-]cutting\b|\bnew\s+(module|service|subsystem|package|app|application|micro-?service|layer|framework|architecture)\b|\b(rewrit(e|es|ing|ten)|rework(s|ed|ing)?|overhaul(s|ed|ing)?|redesign(s|ed|ing)?|re-?architect(s|ed|ing|ure)?|restructur(e|es|ed|ing)|refactor(s|ed|ing)?)\b|\bacross\s+(all|every|the\s+whole|the\s+entire|the)\s+(app|application|codebase|code\s+base|repo|system|modules?|services?|screens?|pages?)\b|\b(all|every)\s+(modules?|services?|screens?|pages?|endpoints?|controllers?|components?)\b|\b(app|system)[\s-]wide\b/i;
const VAGUE = /\bimprov(e|es|ed|ing|ements?)\b|\bclean(s|ed|ing)?[\s-]?up\b|\btidy(ing)?\b|\bpolish(es|ed|ing)?\b|\btbd\b|\bto\s+be\s+(decided|defined|determined)\b|\bas\s+(needed|necessary|appropriate|required)\b|\bwhere\s+(needed|necessary|possible|appropriate)\b|\bif\s+(needed|necessary|possible)\b|\betc\b|\band\s+so\s+on\b|\bvarious\b|\bmisc(ellaneous)?\b|\bsome(how|thing)\b|\benhanc(e|es|ed|ing|ements?)\b|\boptimi[sz](e|es|ed|ing|ation)\b|\binvestigat(e|es|ed|ing|ion)\b|\bexplor(e|es|ed|ing)\b|\blook\s+into\b|\bbetter\b|\?\?/i;
// A concrete done-test: a named test class or file, or an endpoint. Case matters for the class names.
const DONE_TEST = /\b[A-Z][a-z0-9]\w*(Tests?|IT|Spec)\b|[\w-]+\.(test|spec)\.[a-z]+\b|\btest_\w+\.py\b|\b(GET|POST|PUT|PATCH|DELETE)\s+\/\S+|(^|[\s"'`(])\/[a-z][\w-]*(\/[\w{}:.-]+)+/;
const TEST_ONLY = /^\W*((e2e|end[\s-]to[\s-]end|unit|integration|regression|smoke|playwright|cypress)\s+)?(specs?|tests?)\b|\b(e2e|end[\s-]to[\s-]end)\s+(specs?|tests?|suite)\b|\btests?[\s-]only\b/i;
const flowReason = (rule, detail) => `${rule}: ${detail}`.replace(/[()]/g, "").replace(/\|/g, "/").replace(/\s+/g, " ").trim();
function pickFlow(rowText) {
  const row = stripFlowLabel(rowText);
  const text = taskCell(row);
  const ref = tableCell(row, 3);
  const loop = (rule, detail) => ({ flow: "loop", rule, reason: flowReason(rule, detail) });
  const light = (rule, detail) => ({ flow: "light", rule, reason: flowReason(rule, detail) });
  const q = row.match(QUALITY_TAG);
  if (q) return loop("quality-first", `the row is tagged "${q[0]}"`);
  const c = classifyRow(row);
  if (LOOP_RULE[c.rule]) return loop(LOOP_RULE[c.rule], c.why);
  for (const [name, re] of RISK) {
    const hit = name === "auth" || name === "security" ? ref.match(re) : null;
    if (hit) return loop(LOOP_RULE[name], `the Architecture Ref names "${hit[0]}"`);
  }
  const d = text.match(DATA_RISK);
  if (d) return loop("data-integrity risk", `"${d[0]}"`);
  const l = text.match(LARGE);
  if (l) return loop("large cross-cutting change or new module", `"${l[0]}"`);
  const docs = new Set((ref.match(/[\w./-]+\.md\b/gi) || []).map((f) => f.toLowerCase()));
  if (docs.size >= 4) return loop("large cross-cutting change or new module", `the Architecture Ref names ${docs.size} docs`);
  const v = text.match(VAGUE) || ref.match(/\btbd\b|\?\?/i);
  if (v && !DONE_TEST.test(text)) return loop("vague acceptance criteria", `"${v[0]}" and no named test or endpoint`);
  const t = text.match(TEST_ONLY);
  if (t) return light("test-only", `"${t[0].trim()}" follows the existing test patterns`);
  if (LIGHT_RULE[c.rule]) return light(LIGHT_RULE[c.rule], `"${c.hit}"`);
  return light("small and clear", "no loop rule fired");
}
// light -> mechanical (docs and fix rows keep their own light profile), loop -> engine.
function flowProfile(flow, rowText) {
  if (flow === "loop") return "engine";
  const c = classifyRow(rowText).profile;
  return c === "docs" || c === "fix" ? c : "mechanical";
}
// <<< flow rules
// The row's flow label: from the row text the planner returned, else from its flowLabel field (a planner that
// shortened the row still copies the marker there).
const rowLabel = (p) => parseFlowLabel(p.taskRow) || parseFlowLabel(p.flowLabel);
// An explicit run option (rowProfiles, then profile) wins; an escalation (a light build that found risky work, or a
// row sent back by "flow.mjs escalate") beats both. Under the default profile "auto" the order is: the flow label in
// the row, the profile recorded in the row's state, then the flow picker. A label is never changed by usage pressure
// (opts.usagePressure, set by scripts/autobuild.mjs when the 5-hour window has room for a light session but not for
// a loop one); a row with no label and no recorded profile leans light under it.
function chooseProfile(p) {
  if (p.escalated) return { profile: "engine", why: `escalated earlier: ${p.escalated}` };
  const row = opts.rowProfiles[p.taskId];
  if (PROFILE_NAMES.includes(row)) return { profile: row, why: `rowProfiles["${p.taskId}"]` };
  if (opts.profile !== "auto") return { profile: opts.profile, why: `profile option "${opts.profile}"` };
  const label = rowLabel(p);
  if (label) return { profile: flowProfile(label.flow, p.taskRow), why: `flow label "${label.flow}" in the row${label.reason ? ` (${label.reason})` : ""}` };
  if (PROFILE_NAMES.includes(p.storedProfile)) return { profile: p.storedProfile, why: "recorded in the row's state file" };
  const auto = pickFlow(p.taskRow);
  if (opts.usagePressure && auto.flow === "loop")
    return { profile: flowProfile("light", p.taskRow), why: `usage pressure (${opts.usagePressure}): a row with no flow label runs light; the rules said loop (${auto.reason})` };
  return { profile: flowProfile(auto.flow, p.taskRow), why: `flow ${auto.flow}, ${auto.reason}` };
}
const flowOf = (profile) => (profile === "engine" ? "loop" : "light");

// ---------- stages ----------
// The profile is only known after plan (auto classifies the row the planner returns), so plan runs on the explicit
// profile's tier when there is one and on the "auto" tier (sonnet, low) otherwise.
function planProfile() {
  if (opts.task && PROFILE_NAMES.includes(opts.rowProfiles[opts.task])) return opts.rowProfiles[opts.task];
  return opts.profile === "auto" ? null : opts.profile;
}
async function plan(done) {
  const pp = planProfile();
  const planProfileJson = pp ? JSON.stringify(pp) : "null";
  const forced = opts.task
    ? `The owner asked for task "${opts.task}" specifically: pick it if it is eligible or resumable, otherwise stop with the reason.`
    : "";
  // A "[BLOCKED]" row is resumed only when the owner names it: naming it is the go-ahead that the blocker is cleared.
  const blockedResume = opts.task
    ? `
Blocked row: because the owner named "${opts.task}", a Status that starts with "[BLOCKED]" on that row is resumable too (never on another row). The owner naming it is the go-ahead, so a blocked reason that names a pending decision (rule 4 below) does not stop it. The checks are the "[IN PROGRESS]" ones: clean tree, its Branch exists locally or on origin, the state is readable after switching to it, baseCommit is an ancestor of HEAD. When "${STATE_DIR}/<id>.json" is gone because an earlier close removed it ("git log -1 --diff-filter=D --format=%H -- ${STATE_DIR}/<id>.json" prints that commit), restore the state from its parent: "git checkout <hash>^ -- ${STATE_DIR}/<id>.json", then "git checkout <hash>^ -- ${STATE_DIR}/<id>" (this second one may match nothing). When you read the trailers instead, leave "close" out of completedStages. Then pick the row with resuming=true and, unlike an "[IN PROGRESS]" resume, make one commit: set the row's Status cell to exactly "[IN PROGRESS]" (the blocked reason and its note go; the Branch cell stays), mark the blocked attempt's log entry as superseded (the close stage of that attempt wrote a docs/handoff.md entry whose "## " heading line names <id> with "[BLOCKED]", and it is no longer true: append ", superseded: resumed <today, from 'date +%F'>" to the end of that heading line, on every such heading for <id> that does not say superseded yet; change nothing else in docs/handoff.md, its bullets stay as history; skip this when the file or such a heading does not exist), add any restored state, and commit: ${commitWithTrailer("docs: TODO <id> in progress again", "<id>", "plan")}. ${pushText("<branch>")} If a check fails, pick nothing and set stopReason to the check that failed; do not return staleBlocked for a blocked row.`
    : "";
  return agent(
    `${COMMON}

Stage: plan. Pick the next TODO task and open its branch. Read only: TODO_WORKFLOW.md, "git status --short", "git branch --show-current", "git log --oneline -5", and (for resume checks) the row's branch with its tracked state file "${STATE_DIR}/<id>.json"${opts.task ? ` (and, for a blocked row, the "## " headings of docs/handoff.md)` : ""}.
Already done this run: ${done.length ? done.join(", ") : "nothing"}.
${forced}

Preconditions, checked first; on failure set stopReason and pick nothing:
- TODO_WORKFLOW.md or SOURCE_OF_TRUTH.md missing -> stopReason "missing <file>: run the architect skill first".
- Working tree dirty -> stopReason "dirty tree: <git status --short, verbatim>".
- Commands: take the "## Commands" table from CLAUDE.md (root row, plus the package row that the task touches). If CLAUDE.md has no such section, fall back ONLY to a single unambiguous root manifest whose scripts name test/lint (package.json "scripts", pyproject/Makefile targets); if there is none, or more than one candidate, stopReason "no ## Commands table in CLAUDE.md and no single root manifest; add the table". Never guess a command.

Resume first: a row whose Status is "[IN PROGRESS]" (an escalated row keeps its earlier note after that token) is resumable only when ALL hold: the tree is clean; its Branch exists locally, or on origin (when "git remote" lists origin, run "git fetch origin <branch>"; "git switch <branch>" then creates the tracking branch); after switching to that branch its state is readable; "git merge-base --is-ancestor <baseCommit> HEAD" exits 0. The state is "${STATE_DIR}/<id>.json" on that branch (it needs baseCommit). When that file is missing, read the trailers instead: "git log --grep='${trailer("<id>", "")}' --format=%H%n%B" lists the commits whose message carries "${trailer("<id>", "<stage>")}"; completedStages are the stages they name, and baseCommit is the parent of the oldest of them (the plan commit: "git rev-parse <hash>^"). A row started before tracked state existed may instead have "${opts.scratch}/<id>/plan.json" with baseCommit: then completedStages is ["plan"]. None of the three: not resumable. A local ${opts.scratch}/ is never needed, so a fresh clone of the pushed branch resumes the same way. Then pick the row with resuming=true, reuse the stored baseCommit, and return completedStages, artifacts (the file's object, verbatim; {} when read from trailers), storedProfile (the file's profile, else null) and escalated (the file's escalated, else null). If a stale "[IN PROGRESS]" row fails any of those checks, do not pick it: return staleBlocked = {taskId, reason, branch (the row's branch if it exists, else null)} (the loop closes it as BLOCKED for a human) and taskId null.${blockedResume}

Otherwise eligibility, in file order, first match wins:
1. Status is exactly "[ ]". An empty or "—" Branch cell does not rule the row out: when the row passes rules 2-5 you name its branch (below). The exception is a row whose own text says it has no branch of its own (it runs on other rows' branches or pull requests): ineligible.
2. Every earlier row in the same phase is FINISHED, DONE, or BLOCKED for a reason that does not affect this task's code.
3. No owner action is needed: no decision to ratify, no account, purchase, device, playtest, or GUI install. A task that needs a tool not on this machine (check "<tool> --version" only when the row names it) is ineligible.
4. A BLOCKED row that names a pending decision makes every task whose Architecture Ref depends on it ineligible until the docs record the decision.
5. Rows in a later phase are eligible only when no earlier phase has an eligible row.
If nothing is eligible, stopReason names the first two rows you rejected and why, one line.

When you pick a task:
- Record baseCommit = "git rev-parse HEAD" BEFORE any edit (when resuming, the stored one).
- Branch: the row's Branch cell. When a "[ ]" row's cell is empty or "—", derive the name: "feature/<id>-<slug>", where <id> is the task id in lower case (a character that is not a letter, a digit, "." or "-" becomes "-") and <slug> is 2 to 4 lower-case words from the Task cell that say what the row builds, joined with "-" (letters and digits only). Example: row NTF-01 "Backend: GET /api/me/waiting, one scoped count ..." gives "feature/ntf-01-waiting-counts-read". When that name is already a branch, locally or on origin, add one more word. Write it into the row's Branch cell (in backticks when the other rows' cells use them) in the same edit that sets the status, so the plan commit carries it. Only the branch name is filled in: every other rule, and any approval the repo's own docs ask for, is checked as before.
- If the row's branch exists, "git switch" to it; otherwise "git switch -c <branch>" from the current HEAD. Never main.
- Not resuming: edit the row's Status to "[IN PROGRESS]" (skip when already so) and write "${STATE_DIR}/<id>.json" = {"taskId": "<id>", "profile": ${planProfileJson}, "baseCommit": "<baseCommit>", "branch": "<branch>", "completedStages": ["plan"], "artifacts": {"plan": {"taskRow": "<the row, verbatim>", "docsToRead": [...], "commands": {...}}}} (create the directory). Commit both files in one commit: ${commitWithTrailer("docs: TODO <id> in progress", "<id>", "plan")}. ${pushText("<branch>")}
- Resuming: commit nothing; the state is already on the branch${opts.task ? " (the one exception is the blocked row above)" : ""}.
- Flow label: a row's Task cell may end with a marker, "(flow: light - <reason>)" or "(flow: loop - <reason>)". It is the owner's choice of flow for that row (light: one build session and the batch review; loop: the full pipeline) and part of the row: never add, change or remove it. Return taskRow verbatim with it, and copy the marker into flowLabel (null when the row has none). The loop reads it to pick the row's profile.
- docsToRead: the row's Architecture Ref links plus the SOURCE_OF_TRUTH.md sections on invariants and on the domain the task touches.
- leftForThisTask: every "Left for <id>" sentence in other rows or docs/handoff.md that names this id, and a "Left for batch-review: ..." note in the row's own Status cell.
- verifySkill: "${VERIFY_SKILL}" when that file exists on the row's branch (look after switching to it: "ls ${VERIFY_SKILL}"), else null. Do not open it.
- commands: {install, test, lint, format, notes} copied from the Commands table (null when the table has no such column for the scope).`,
    { label: "plan", phase: "Plan", model: MODELS[pp || "auto"].plan, effort: EFFORTS[pp || "auto"].plan, schema: PLAN_SCHEMA },
  );
}

async function scout(p) {
  return agent(
    `${COMMON}

Stage: scout. Read-only. Report locations, never file contents.
Task ${p.taskId}: ${p.taskRow}
Docs named by the task: ${p.docsToRead.join(", ") || "none"}
Carried-over notes: ${p.leftForThisTask.length ? p.leftForThisTask.join(" | ") : "none"}

Do: find every source file, symbol and existing test the task will touch or must reuse (grep and glob; read only excerpts); for each doc in the list, find the exact heading and line range that governs this task; note conventions the builder must copy (import style, test helpers, how existing tests are structured). Mark each file's scope: modify, create, reuse, or read.
Don't: read whole files, propose designs, edit anything (the checkpoint below is the one write).
Keep "why" under 15 words each; at most 25 files.
Then write your structured answer, as JSON, to ${stateDir(p.taskId)}/scout.json. ${checkpoint(p, "scout", `scout to "${stateDir(p.taskId)}/scout.json"`)}`,
    { label: `scout:${p.taskId}`, phase: "Scout", model: M.scout, effort: E.scout, schema: SCOUT_SCHEMA },
  );
}

async function spec(p, s) {
  const dir = stateDir(p.taskId);
  return agent(
    `${COMMON}

Stage: spec. Docs first, then a spec the builder can follow without judgment calls.
Task ${p.taskId}: ${p.taskRow}
Branch: ${p.branch} (already checked out). Base commit: ${p.baseCommit}. Resuming: ${p.resuming ? "yes, read the existing " + dir + "/spec.md and update it instead of starting over" : "no"}.
Carried-over notes: ${p.leftForThisTask.length ? p.leftForThisTask.join(" | ") : "none"}
Commands from CLAUDE.md: ${fmtCommands(p.commands)}
Scout report (locations only): ${JSON.stringify(s)}

Read: the doc sections the row names (${p.docsToRead.join(", ") || "none named"}) at the headings and line ranges the scout listed, the SOURCE_OF_TRUTH.md sections on invariants and on this task's domain, the relevant ranges of the source files the scout listed, and the "## Reusable patterns" section of docs/handoff.md when that file has one (that section only, not the log entries under it).
Context budget: the scout already searched the repo, so do not explore it again: no repo-wide grep or glob, no directory browsing, no test or build run. Read by line range (a whole file only when it is under about 300 lines) and read each range once: note what the spec needs the first time, and do not open a range again. A file the scout did not list is opened only when a listed file depends on it and section 3 needs its surface: at most 5 such files, and one grep for a named symbol is fine where the scout missed it.

Reusable patterns: earlier tasks left them for this one. For each pattern that bears on this task, put it where the builder will meet it: a helper or convention in section 3 or 4 of the spec, a trap in section 6, each with the file path the pattern names. A pattern that does not bear on this task gets no mention.

Architecture-change rule: if the task changes any architectural fact (a surface, a shape, a constant, a message, a storage layout), update SOURCE_OF_TRUTH.md, then ARCHITECTURE_ROADMAP.md, then the docs/architecture/NN-*.md file FIRST, and commit "docs(<area>): <what>" before writing the spec. Record the surface (signatures, file names, test names) in the doc so the code has something to match. If nothing architectural changes, change no docs.

Least code that satisfies the row: reuse existing helpers before writing new ones; no new dependencies unless a doc already names them; no scaffolding for later tasks; one file where one file will do.

Write ${dir}/spec.md with exactly these sections:
1. Goal (2 lines) 2. Files to create or modify (exact paths, one line each) 3. Surface (signatures, types, constants; copy from the docs) 4. Tests to write (file, test name, what it asserts) 5. Verification commands (literal shell strings from the Commands table: lint and format only. Never the full test command: the build runs the affected tests, picked from the diff by scripts/affected-tests.mjs, plus every test section 4 names, and CI runs the full suite) 6. Do not (things the builder must not touch or invent) 7. Acceptance criteria (checkable statements, each traceable to the task row) 8. Unverified APIs (external library surfaces you did not confirm in this repo or its installed packages; empty list if none).
Keep spec.md under 120 lines. verifyCommands in your output = the section 5 strings.
If the task cannot be specified from the docs (a decision is missing), do not guess: keep any doc edit you already committed, discard uncommitted stray edits ("git checkout -- <file>" only for files you touched), set stopReason naming the missing decision, and skip the checkpoint.
When stopReason is null: ${checkpoint(p, "spec", `spec to "${dir}/spec.md" and verifyCommands to your verifyCommands array`)} spec.md goes into that commit.`,
    { label: `spec:${p.taskId}`, phase: "Spec", model: M.spec, effort: E.spec, schema: SPEC_SCHEMA },
  );
}

async function research(p, sp) {
  const dir = stateDir(p.taskId);
  return agent(
    `${COMMON}

Stage: research. Verify library facts; never guess.
Task ${p.taskId}. Spec: ${sp.specPath}. APIs the spec could not verify: ${sp.unverifiedApis.join(" | ")}
Do: for each API, confirm the exact signature and behavior against the installed version (the package's manifest for the version, then its type definitions or source) or via the context7 MCP tools (load them with ToolSearch). Note the source of each fact.
Don't: edit any repo file besides research.md and the checkpoint, read the rest of the codebase.
Write ${dir}/research.md: one heading per API, then "Verified:" facts with their source, then "Unverified:" for anything you could not confirm. Under 80 lines.
${checkpoint(p, "research", `research to "${dir}/research.md"`)}`,
    { label: `research:${p.taskId}`, phase: "Research", model: M.research, effort: E.research, schema: RESEARCH_SCHEMA },
  );
}

async function build(p, sp, hasResearch) {
  const dir = stateDir(p.taskId);
  return agent(
    `${COMMON_LIGHT}

Stage: build. Implement the spec exactly; the spec is the contract.
Task ${p.taskId} on branch ${p.branch}. Base commit: ${p.baseCommit}. Read ${sp.specPath}${hasResearch ? ` and ${dir}/research.md` : ""} first, then only the files the spec names (plus anything they import that you must understand).${p.resuming ? `\nResumed row: an earlier build attempt may have left commits ("git log --oneline ${p.baseCommit}..HEAD") and ${dir}/build.md on the branch. Read both first, keep what is there, and do only what is still missing or failing.` : ""}${verifySkillText(p)}
Verification. ${engineVerify(p, sp)}

Do:
- Implement every item in "Files to create or modify" and "Tests to write".
- Run the verification above; the tests it selects and lint must exit 0 before you finish. Run the format command if lint complains about formatting.
- Commit per logical step (Conventional Commits: feat/fix/refactor/test/chore/docs, subject under 72 chars). Several small commits beat one big one.
- If you must deviate from the spec (an assumption in it is wrong), do the smallest correct thing and list it under deviations.
Don't:
- Touch SOURCE_OF_TRUTH.md, ARCHITECTURE_ROADMAP.md, docs/architecture, docs/handoff.md, or TODO_WORKFLOW.md. The status update belongs to a later stage; a TODO edit by the builder is a defect.
- Report testsPassed or lintPassed as true unless the command exited 0; list every failing test under failingTests. A lint failure in a file you did not touch still fails lint (fix it if small, otherwise report it).
- Add dependencies, abstractions, or files the spec does not name. Mark nothing done that the tests do not prove.
If you cannot proceed (missing tool, a spec contradiction you cannot resolve with a small deviation), stop, leave the tree committed or clean, and set blockedReason.
Write ${dir}/build.md: commits made, test and lint results (last lines only), deviations, doubts. Under "Tests" give the affected-tests exit code and scope, each test command exactly as run, and the test classes or files with how many tests each ran: the review stages run those and nothing wider. Under 60 lines.
${checkpoint(p, "build", `buildReport to "${dir}/build.md", failingTests to the list you return`)} build.md goes into that commit. When you set blockedReason, commit build.md alone with a plain message and skip the checkpoint.`,
    // effort named: an agent() without one inherits the launching session's effort (measured 2026-10-04: "high" from a
    // high-effort session), so the build stage would otherwise cost whatever the person's own setting is.
    { label: `build:${p.taskId}`, phase: "Build", model: M.build, effort: E.build, schema: BUILD_SCHEMA },
  );
}

async function measure(p) {
  return agent(
    `${COMMON}

Stage: measure. Read-only, mechanical, apart from the checkpoint. Run "git diff --stat ${p.baseCommit}..HEAD -- . ${EXCLUDE_STATE}" and "git diff --name-only ${p.baseCommit}..HEAD -- . ${EXCLUDE_STATE}" (the loop's own state under ${STATE_DIR}/ is left out) and report:
- filesChanged, linesChanged (insertions + deletions from --stat's summary line; 0 if empty).
- docsOnly: true when every changed path is markdown or under docs/.
- ${BEHAVIOR_RULE}
- touchesTrustBoundary: true when any changed path or its directory name contains auth, session, token, secret, payment, billing, upload, permission, or handler (case-insensitive); list them under trustPaths.
- languages: file extensions seen, e.g. ["ts","py"].
Do not read file contents beyond the two commands.
${checkpoint(p, "measure", "measure to your structured answer")}`,
    { label: `measure:${p.taskId}`, phase: "Measure", model: M.measure, effort: E.measure, schema: MEASURE_SCHEMA },
  );
}

// Lens text. Breadth lenses run on M.refute; invariants and critic run on their own models.
const LENSES = {
  correctness: {
    model: () => M.refute,
    text: (p, sp) => `Lens: correctness and tests. Check the build's verification yourself, without rerunning the suite. ${engineVerify(p, sp, "lens")}
A "done" claim is not evidence. Then read the diff for logic errors, off-by-one and boundary cases, unhandled failure paths, tests that cannot fail, and spec items with no test. If a test or lint command exits non-zero, or you could not run one that should run, verdict is fail and the failing command is a blocking finding (no test to run on exit 3 or 4 is not a failure). A TODO_WORKFLOW.md or docs/handoff.md edit in a commit that carries no "${trailer(p.taskId, "plan")}" or "${trailer(p.taskId, "close")}" trailer is blocking (the builder must not touch them).
Base check. The task row is: "${p.taskRow}". Set baseCheck in your output, every time:
- The row adds behavior and repairs nothing that existed at the base commit: baseCheck "not-a-bug-fix", and skip the recipe.
- The row fixes a defect in behavior that existed at the base commit: a test that passes without the fix proves nothing, so confirm the new test fails there. Recipe: (1) "git diff --name-only --diff-filter=AM ${p.baseCommit}..HEAD" and keep the test files; (2) "git worktree add --detach ${scratchDir(p.taskId)}/base ${p.baseCommit}"; (3) copy those test files, and nothing else, from the working tree to the same paths under ${scratchDir(p.taskId)}/base; (4) run only those test files inside ${scratchDir(p.taskId)}/base, by class or file name in the narrowed command form (never the whole suite; when the command cannot be narrowed to them, skip the run and report "not-run"); (5) "git worktree remove --force ${scratchDir(p.taskId)}/base", whatever step 4 did. Then read step 4's output. The new test fails on its assertion about the defect: baseCheck "fails-on-base". The new test passes: baseCheck "passes-on-base", and a blocking finding citing the test file, because the test does not pin the bug. It could not run, or it failed for another reason (a module the base commit lacks, an install the worktree lacks): baseCheck "not-run", with the reason as an advisory finding.`,
  },
  acceptance: {
    model: () => M.refute,
    text: (p, sp) => `Lens: acceptance. Take section 7 (Acceptance criteria) of ${sp.specPath} and check each criterion against the diff and the tests, one by one: is it implemented, and is there a test that would fail if it were not? An unmet or untested criterion is a blocking finding citing the file that should satisfy it. Also compare section 2 (files) with "git diff --name-only ${p.baseCommit}..HEAD": files changed that the spec did not name are advisory unless they change behavior. Do not run the tests; the correctness lens does.`,
  },
  invariants: {
    model: () => M.invariants,
    text: (p, sp) => `Lens: architecture and invariants. Read the invariants section of SOURCE_OF_TRUTH.md (whatever it lists; there may be none) and the docs the task cites (${p.docsToRead.join(", ") || "none"}). Check the diff against every invariant that applies and where the docs say it is enforced; check the docs-first rule (does the doc describe every surface that shipped, and does the code match the documented surface?); check the spec's "Do not" section; check for dependencies, abstractions or files that the spec did not ask for. Do not run the tests.`,
  },
  security: {
    model: () => M.refute,
    text: (p, sp, m) => `Lens: security at the trust boundary. The diff touches ${m.trustPaths && m.trustPaths.length ? m.trustPaths.join(", ") : "paths that look security-relevant"}. Check: input validation at the boundary, authz/authn on every new or changed handler, injection (SQL, shell, template, path), secrets in code or logs, error messages that leak internals, insecure defaults. Cite file and line for each. Do not run the tests.`,
  },
  adversary: {
    model: () => M.refute,
    text: (p, sp) => `Lens: adversarial test. Write ONE test that you believe the implementation fails: an edge case, a failure path, or an acceptance criterion from ${sp.specPath} section 7 that the existing tests do not pin. Put it in the test location the spec names and run only that test, by class or file name (the repo's test command narrowed to it). Do not rerun the suite or the build's other tests. If it FAILS, leave the test file uncommitted in the tree and report the failure as a blocking finding citing the test file (the fixer will adopt it). If it PASSES, delete the test file (leave the tree exactly as you found it) and report verdict pass with what you tried under advisory. Never commit.`,
  },
  critic: {
    model: () => M.critic,
    text: (p, sp) => `Lens: completeness critic. Compare ${sp.specPath} against the task row itself: "${p.taskRow}" and the carried-over notes: ${p.leftForThisTask.length ? p.leftForThisTask.join(" | ") : "none"}. What did the spec leave out that the row asks for? What did it add that the row does not? An omission that the row plainly requires is a blocking finding citing the spec file and the section that should carry it; scope creep and ambiguity are advisory. Scope: the spec versus the row. Existing docs/handoff.md entries and "Left for" notes describe earlier attempts that the planner already consumed into this run; the scout's report lives only in memory (no file); the TODO row's status cell is the close stage's job. None of those is a finding. Do not run the tests.`,
  },
};

async function refute(p, sp, m, lens, round) {
  return agent(
    `${COMMON_LIGHT}

Stage: refute. Your job is to REFUTE the builder's claim that task ${p.taskId} is done. Edit nothing and commit nothing, except where the lens text below says otherwise.
Spec: ${sp.specPath}. Builder report: ${sp.light ? "none (light profile)" : stateDir(p.taskId) + "/build.md"}. Diff: "git diff ${p.baseCommit}..HEAD". That range also contains the planner's "docs: TODO ${p.taskId} in progress" commit (the TODO_WORKFLOW.md status cell, and the Branch cell when the planner named the branch), any "docs(...)" commits from the spec stage, and the loop's own state under ${STATE_DIR}/ (state file, spec.md, build.md, checkpoint commits); all are expected, not findings, and the spec's file list never mentions them. A row that ended BLOCKED and was resumed by its owner also carries that earlier attempt's records: the close stage's "docs: TODO ${p.taskId} blocked" commit (its TODO note and its docs/handoff.md entry) and the planner's "docs: TODO ${p.taskId} in progress again" commit, which marks that entry "superseded: resumed <date>". Every such commit carries a "${trailer(p.taskId, "plan")}" or "${trailer(p.taskId, "close")}" trailer ("git log --format='%h %s%n%b' ${p.baseCommit}..HEAD -- TODO_WORKFLOW.md docs/handoff.md" shows them). They are the row's history: expected, not findings, not "extra" commits, and a superseded handoff entry is not compared with the code as it is now.${sp.light ? ` This row ran on the light "${p.profile}" profile and has no spec.md: wherever the lens text names the spec or one of its sections, use the TODO row "${p.taskRow}" and the doc sections it names instead. The measure stage flagged it (${[...(m.trustPaths || []), ...(m.ddlFiles || [])].join(", ") || "trust boundary"}), which is why it gets the full review.` : ""} Review the spec-stage doc commits for consistency with the code. A TODO_WORKFLOW.md or docs/handoff.md change in a commit without one of those two trailers is blocking. Round ${round}.
${LENSES[lens].text(p, sp, m)}
Blocking = wrong to merge (bug, failing or missing test for a spec item, invariant broken, docs and code disagree). Advisory = worth carrying to the TODO row's "Left for" note, not worth a fix round. One line per finding with file and line. A fail verdict without a cited finding counts only as a vote; cite what you can. Default to fail when uncertain.`,
    {
      label: `refute:${lens}:${p.taskId}:r${round}`,
      phase: "Refute",
      model: LENSES[lens].model(),
      effort: lens === "invariants" || lens === "critic" ? E[lens] : E.refute,
      schema: REFUTE_SCHEMA,
    },
  );
}

function lensesFor(round, m, carried) {
  const core = ["correctness", "acceptance", "invariants"];
  // Later rounds re-run the core plus any lens that blocked last round, so its finding can come back
  // (and reach the arbiter if disputed) instead of vanishing. The adversary is not re-run: its test is in the tree.
  if (round >= 2) return core.concat(carried.filter((l) => LENSES[l] && !core.includes(l) && l !== "adversary")).filter((l) => !SKIP.has(l));
  const extra = [];
  if (m.touchesTrustBoundary) extra.push("security");
  if (!m.docsOnly && m.linesChanged >= 30) extra.push("adversary");
  extra.push("critic");
  return core.concat(extra).filter((l) => !SKIP.has(l));
}

// Evidence-weighted merge: a cited finding always blocks; uncited fail verdicts block only when >= 2 lenses agree.
function merge(votes) {
  const blocking = [];
  const seen = new Set();
  for (const v of votes) {
    for (const f of v.blocking) {
      if (!f.file || f.file === "unknown") continue;
      const k = findingId(f);
      if (seen.has(k)) continue;
      seen.add(k);
      blocking.push({ ...f, lens: v.lens });
    }
  }
  const uncitedFails = votes.filter((v) => v.verdict === "fail" && !v.blocking.some((f) => f.file && f.file !== "unknown"));
  if (!blocking.length && uncitedFails.length >= 2) {
    blocking.push({
      file: "unknown",
      line: null,
      issue: `${uncitedFails.length} lenses (${uncitedFails.map((v) => v.lens).join(", ")}) failed the build without a cited finding; rerun the verification commands and read the diff`,
      fix: "make the verification commands pass and address what the diff shows",
      lens: "vote",
    });
  }
  const advisory = votes.flatMap((v) => v.advisory.map((f) => ({ ...f, lens: v.lens })));
  return { blocking, advisory, uncitedFails: uncitedFails.map((v) => v.lens) };
}

async function arbiter(p, disputed) {
  return agent(
    `${COMMON}

Stage: arbiter. Read-only. A reviewer raised each finding below, the fixer disputed it instead of fixing it, and the reviewer raised it again. Rule on each: "upheld" (the finding is real and must be fixed) or "dismissed" (the fixer is right; the finding is wrong or already handled). Read the diff "git diff ${p.baseCommit}..HEAD" and the cited lines yourself; do not take either side's word.
${disputed.map((d, i) => `${i + 1}. key ${findingKey(d.finding)} | finding: ${d.finding.issue} -> ${d.finding.fix} | fixer's dispute: ${d.reason}`).join("\n")}
Return one ruling per key, with a one-line reason.`,
    { label: `arbiter:${p.taskId}`, phase: "Arbiter", model: M.arbiter, effort: E.arbiter, schema: ARBITER_SCHEMA },
  );
}

async function fix(p, sp, blocking, round, upheld = []) {
  return agent(
    `${COMMON_LIGHT}

Stage: fix. Address every blocking review finding for task ${p.taskId}, nothing else.
Spec: ${sp.specPath}. Branch ${p.branch}. Round ${round}.${verifySkillText(p)}
Verification. ${engineVerify(p, sp, "fix")}
Findings (the key in brackets is file:line; use it in fixed/notFixed):
${blocking.map(fmtFinding).join("\n")}

Do: fix each finding with the smallest correct change; add or repair the test that proves it. If an uncommitted test file is sitting in the tree (left by the adversarial lens), adopt it: make it pass and commit it with the fix. Run the verification above; commit "fix(<area>): <what>" (or test:/docs: as fits). If a finding is wrong, say so under notFixed with its key and a one-line reason instead of changing code.
${upheld.length ? `Upheld by the arbiter, so not disputable again (fix them, or say under notFixed why no change inside this task can satisfy them): ${upheld.join(", ")}. When the spec forbids the only fix (a "Do not" item blocks a verification command from passing), make the smallest change that lets the command pass, say so in the commit, and list the spec item under notFixed as "spec amendment needed".` : ""}
Don't: refactor, widen scope, touch TODO_WORKFLOW.md or docs/handoff.md.
testsPassed: true only when the tests of the verification above exited 0 after your last change.
When you committed a fix: ${checkpoint(p, "fix")}`,
    { label: `fix:${p.taskId}:r${round}`, phase: "Fix", model: M.fix, effort: E.fix, schema: FIX_SCHEMA },
  );
}

const TESTS_FAILED_RULE = `Tests: when the outcome carries failingTests, name each of them in the note as failed, and never write that the tests pass ("passes", "passes locally", "green", "all tests pass") about them or about the row. Say "passed" only of tests the outcome does not list as failing.`;

async function close(p, sp, outcome) {
  const dir = stateDir(p.taskId);
  const statusCell = outcome.status === STATUS.blocked ? `${STATUS.blocked} ${outcome.reason}` : outcome.status;
  const subject =
    outcome.status === STATUS.finished ? "finished, pending merge" : outcome.status === STATUS.blocked ? "blocked" : "not started";
  return agent(
    `${COMMON}

Stage: close. Record the outcome of task ${p.taskId} where the next session will look. You are the only stage that edits TODO_WORKFLOW.md and docs/handoff.md.
Branch ${p.branch}. If you are not on it and it exists, switch to it first. If you are on main and it does not exist, do not commit: return ok false. Outcome: ${JSON.stringify(outcome)}
Read ${dir}/build.md and ${sp ? sp.specPath : dir + "/spec.md"} (sections 1 and 8 only) if they exist; if not, work from the outcome alone.
${TESTS_FAILED_RULE}

1. TODO_WORKFLOW.md, row ${p.taskId}: set Status to "${statusCell}" followed by a note in the same register as the finished rows above it: which docs changed (if any), the one-line result, then "Left for <next task id or 'later'>: ..." carrying every advisory finding, deviation and disputed finding worth keeping. Under 90 words. Do not touch other rows. ${outcome.status === STATUS.todo ? 'The status goes back to "[ ]" because nothing was built; the note says why the loop stopped.' : ""}
2. docs/handoff.md: create it if missing with a two-line header saying it is the build loop's log, newest first. Insert one entry above the newest existing entry: "## <date from git log -1 --format=%cs> — ${p.taskId} ${outcome.status} (${p.branch})" then 3-6 bullets: what shipped, refute rounds and what they caught, what stays open. Do not recommend which row to pick next; the planner decides from TODO_WORKFLOW.md.
3. docs/handoff.md, section "## Reusable patterns": it sits between the header and the newest entry; create it there if it is missing. It holds what stays true for every later task in this repo, which the entry in step 2 does not: a helper to call, a test or naming convention the builder had to follow, a quirk of a command, a trap a review lens caught. Work in this order:
   a. Remove an existing bullet that an advisory finding in the outcome cites as stale or already resolved. Leave every other existing bullet as it is.
   b. List the candidates from build.md (deviations, doubts) and from the outcome's advisory findings. Split a candidate that carries both a fact and something unsettled: the fact is one candidate and the unsettled part is another. Then put one question to each: "will this sentence still be true after the next row is built?" A fact about how the code, the tests or a command behave today, which a later builder has to respect, passes: it is a pattern. An open item fails: a doc and the code that disagree, behavior nobody has specified yet, a fix or a decision still owed, anything a later row is expected to settle. A candidate that fails goes in the "Left for" note of step 1 and gets no bullet here.
   c. Add the candidates that passed, at most 3, one bullet each in this shape: "- <the pattern, one line> (<file path it lives in>; from ${p.taskId})". Skip one the section already holds; keep the section at 12 bullets or fewer by merging near-duplicates.
   When no candidate passes, add no bullet. A section with no bullet at all holds the single line "- none yet", which the first real bullet replaces.
4. ${
      outcome.keepState
        ? `Keep the loop's resume state: do NOT remove ${statePath(p.taskId)} or ${dir}. The build is blocked, and the owner resumes this row by its task id from that state once the blocker is cleared; the close of that later run removes it, so it still never reaches main. Commit both files in one commit, made after both are written`
        : `Remove the loop's resume state, which must never reach main (after reading build.md and the spec above): "git rm -r -q --ignore-unmatch ${statePath(p.taskId)} ${dir}". Commit both files and that removal in one commit, made after all are written`
    }: ${commitWithTrailer(`docs: TODO ${p.taskId} ${subject}`, p.taskId, "close")}. Never --amend; if that commit left something out, add a second commit with the same subject. If an uncommitted test file left by the adversarial review lens is still in the tree (it was never adopted by a fix), delete it; the note in step 1 records what it tested. Leave "git status" empty. ${pushText(p.branch)}
5. After the commit command has returned, run "git status --short" and "git log -1 --format=%h" and read their output. Only then answer: commit = that hash; ok = true only when the status output is empty and the hash is the commit you just made.`,
    { label: `close:${p.taskId}`, phase: "Close", model: M.close, effort: E.close, schema: CLOSE_SCHEMA },
  );
}

// ---------- light profiles: mechanical | docs | fix ----------
const isLight = (profile) => Boolean(profile) && profile !== "engine";
const ESCALATE_RULE = `Inspect before editing: read the files the row touches first. If the row turns out to need any of the following, stop WITHOUT editing or committing anything and return escalate true with a one-line escalateReason (the loop reruns the row on the full engine profile): a DDL or schema change (CREATE/ALTER/DROP TABLE, ADD/DROP COLUMN, an index or a constraint), auth/authn/authz, session, cookie, token, secret, password, credential, permission or crypto code, an endpoint, route or API contract change, a CI or workflow change, a dependency or stack upgrade.`;
// The pseudo-spec a light row hands to the shared stages (refute lenses, fix): the row itself is the contract.
const lightSpec = (p) => ({ specPath: `the TODO row (light profile, no spec.md): "${p.taskRow}"`, docsChanged: [], unverifiedApis: [], verifyCommands: [], stopReason: null, light: true });

async function lightBuild(p) {
  const prof = p.profile;
  const what =
    prof === "docs"
      ? "Docs row: change documentation only (markdown, docs/, code comments the row names) and run no tests."
      : prof === "fix"
        ? "Bug-fix row: first write or locate a test that reproduces the defect and run it to watch it fail; then make the smallest fix; then run the affected tests."
        : "Mechanical row: make the change the row describes with the least code, add or update a test when behavior changes, then run the affected tests.";
  return agent(
    `${COMMON_LIGHT}

Stage: build. Light profile "${prof}": there is no spec and no prompt-writing step; this prompt is the contract.
Task ${p.taskId} on branch ${p.branch} (already checked out). Base commit: ${p.baseCommit}.
TODO row, verbatim: ${p.taskRow}
Doc sections the row names (read only the parts that govern this row): ${p.docsToRead.join(", ") || "none"}
Carried-over notes: ${p.leftForThisTask.length ? p.leftForThisTask.join(" | ") : "none"}
Commands: the "## Commands" table in CLAUDE.md; the planner copied it as: ${fmtCommands(p.commands)}${verifySkillText(p)}
${what}
${prof === "docs" ? "" : affectedText(p) + "\n"}${ESCALATE_RULE}
Do:
- Commit per logical step (Conventional Commits: feat/fix/refactor/test/chore/docs, subject under 72 chars).
- Run the lint command when the table has one. testsPassed and lintPassed are true only when the command exited 0 (testsPassed is true when the rule above runs no tests). List every failing test under failingTests, by file and test name.
Don't:
- Touch TODO_WORKFLOW.md or docs/handoff.md${prof === "docs" ? "" : ", SOURCE_OF_TRUTH.md, ARCHITECTURE_ROADMAP.md or docs/architecture"}. Do not write handoff entries or reusable patterns, and no build report file.
- Add dependencies, abstractions, or files the row does not need.
If you cannot proceed (missing tool, the row contradicts the code), leave the tree committed or clean and set blockedReason.
${checkpoint(p, "build", "buildReport to one line: the commits made and the test result, failingTests to the list you return")} Skip the checkpoint when you escalate or set blockedReason.`,
    { label: `build:${p.taskId}`, phase: "Build", model: MODELS[prof].build, effort: EFFORTS[prof].build, schema: LIGHT_BUILD_SCHEMA },
  );
}

async function lightMeasure(p) {
  const prof = p.profile;
  return agent(
    `${COMMON_LIGHT}

Stage: measure. Read-only, mechanical, apart from the checkpoint. Run "git diff --stat ${p.baseCommit}..HEAD -- . ${EXCLUDE_STATE}" and "git diff --name-only ${p.baseCommit}..HEAD -- . ${EXCLUDE_STATE}" and report:
- filesChanged, linesChanged (insertions + deletions from --stat's summary line; 0 if empty).
- docsOnly: true when every changed path is markdown or under docs/.
- ${BEHAVIOR_RULE}
- touchesTrustBoundary: true when any changed path or its directory name contains auth, security, token, session, secret, crypto, permission, payment, billing, upload or handler (case-insensitive), or the path is CI (.github/, .gitlab-ci.yml, .circleci/, Jenkinsfile, azure-pipelines.yml), or a dependency manifest or lockfile (package.json, package-lock.json, yarn.lock, pnpm-lock.yaml, pom.xml, build.gradle, build.gradle.kts, settings.gradle(.kts), libs.versions.toml, requirements*.txt, pyproject.toml, poetry.lock, uv.lock, go.mod, go.sum, Cargo.toml, Cargo.lock, Gemfile, Gemfile.lock); list them under trustPaths.
- ddlFiles: for each changed migration file (a .sql file, or a path under a migration/ or migrations/ directory) run "git diff -U0 ${p.baseCommit}..HEAD -- <file>" and list the file when an added line holds CREATE/ALTER/DROP TABLE, ADD COLUMN, DROP COLUMN, CREATE INDEX, CONSTRAINT, GRANT, REVOKE, CREATE ROLE, CREATE POLICY or TRUNCATE (case-insensitive). Empty list when none.
- languages: file extensions seen, e.g. ["ts","py"].
Do not read file contents beyond those commands.
${checkpoint(p, "measure", "measure to your structured answer")}`,
    { label: `measure:${p.taskId}`, phase: "Measure", model: MODELS[prof].measure, effort: EFFORTS[prof].measure, schema: LIGHT_MEASURE_SCHEMA },
  );
}

// rows: [{taskId, taskRow, branch, baseCommit, head}]. The batch review over every mechanical row of the run, or the
// fix profile's one per-row reviewer (p given: it runs the affected tests and checkpoints).
async function lightReview(rows, tier, p = null) {
  return agent(
    `${COMMON_LIGHT}

Stage: review. ${p ? `One reviewer for the light "fix" row ${p.taskId}. Edit nothing except the checkpoint below.` : "One read-only batch review over the rows this run built on the light mechanical profile; none had a per-row review. Edit nothing, commit nothing, run no tests (the fix stage reruns them)."}
Rows (review each diff; changes under ${STATE_DIR}/ and the TODO_WORKFLOW.md status cells are the loop's bookkeeping, not findings):
${rows.map((r, i) => `${i + 1}. ${r.taskId} on ${r.branch}: "git diff ${r.baseCommit}..${r.head}" | row: ${r.taskRow}`).join("\n")}
${p ? affectedText(p) + " A failing test is a blocking finding.\n" : ""}Look for: bugs, a row the diff does not satisfy, a changed behavior with no test or a test that cannot fail, docs and code that disagree, and anything a light profile must not ship: DDL in a migration, an auth/session/token/permission, endpoint, CI or dependency change.
Blocking = wrong to merge; cite file and line and name the row in taskId. Advisory = worth a note, not a fix. Default to fail when uncertain.${p ? "\n" + checkpoint(p, "review", "review to your verdict and the number of blocking findings") : ""}`,
    { label: `review:${p ? p.taskId : "batch"}`, phase: "Review", model: tier.model, effort: tier.effort, schema: REVIEW_SCHEMA },
  );
}

async function lightFix(rows, findings, tier, p = null) {
  const id = p ? p.taskId : "batch";
  return agent(
    `${COMMON_LIGHT}

Stage: fix. Address every blocking finding below, nothing else.
Rows: ${rows.map((r) => `${r.taskId} on ${r.branch} (base ${r.baseCommit})`).join("; ")}${verifySkillText(p || rows.find((r) => r.verifySkill))}
Findings (the key in brackets is file:line; use it in fixed/notFixed):
${findings.map((f, i) => `${fmtFinding(f, i)} (row ${f.taskId || rows[0].taskId})`).join("\n")}

Do: for each row with findings, "git switch <its branch>" when it is not the current one (never main), fix each finding with the smallest correct change and a test that proves it, then run that row's affected tests: ${affectedCommand()} --base <that row's base>; exit 0 run the printed commands and no other test, exit 3 or 4 run no tests. ${NO_FULL_SUITE} Commit with ${commitWithTrailer("fix(<area>): <what>", id, "fix")}. ${p ? "" : pushText("<each branch you committed on>")} End on the branch you started on. A wrong finding goes under notFixed with its key and a one-line reason. testsPassed: the affected tests exited 0 on every row you touched.
Don't: refactor, widen scope, touch TODO_WORKFLOW.md, docs/handoff.md or ${STATE_DIR}/${p ? " (except the checkpoint)" : ""}.${p ? "\nWhen you committed a fix: " + checkpoint(p, "fix") : ""}`,
    { label: `fix:${id}:r1`, phase: "Fix", model: tier.model, effort: tier.effort, schema: LIGHT_FIX_SCHEMA },
  );
}

// After the batch fix: one close-type stage (close is the only stage the guard lets edit TODO_WORKFLOW.md) that
// appends what the batch review found and the fix left open to each affected row, so it is not lost with the run,
// and escalates that row to the loop flow: a blocking finding the light flow's one fix stage could not close means
// the row needs the full pipeline. "flow.mjs escalate" rewrites the row's flow marker to "(flow: loop - escalated:
// blocking review finding)", sets its Status token back to "[IN PROGRESS]" and writes .build-loop/<id>.json with
// "escalated" (the record safety valve 1 leaves), so the next run's plan resumes the row on engine.
// left: Map taskId -> [note]. The trailer stage is "batch-notes".
const BATCH_ESCALATION = "blocking review finding";
const VERIFY_ESCALATION = "verify failed after the batch fix";
const BATCH_NOTES_SCHEMA = {
  type: "object",
  properties: { ok: { type: "boolean" }, commits: STR_ARR, pushError: PUSH_ERROR },
  required: ["ok", "commits"],
};
// verifyFailed: the ids whose only open point is the verify that failed after the batch fix.
async function batchNotes(rows, left, verifyFailed = new Set()) {
  const items = rows.filter((r) => left.has(r.taskId));
  return agent(
    `${COMMON_LIGHT}

Stage: close. Record the batch-review findings the fix stage left open and send those rows to the loop flow; nothing else. You are the only stage that edits TODO_WORKFLOW.md.
Note "git branch --show-current" first: you end on that branch. For each row below: "git switch <its branch>" (never main; a branch that does not exist: skip the row and return ok false). In that branch's TODO_WORKFLOW.md, row <id>: keep the Status cell and its note as they are and append, in the same cell, " Left for batch-review: <the notes, joined with "; ">". One line, under 60 words; do not touch other rows or other files.
Then escalate the row, because a blocking finding that the light flow could not close moves it to the loop flow: run ${pluginScript("flow.mjs", `make its two edits by hand and skip the state file: put "(flow: loop - escalated: ${BATCH_ESCALATION})" at the end of the row's Task cell, in place of a "(flow: ...)" marker when one is there, and change the Status token "${STATUS.finished}" to "${STATUS.inProgress}"`)} escalate <id> --reason "${BATCH_ESCALATION}" --base <its base>. The command rewrites the row's flow marker to "(flow: loop - escalated: ${BATCH_ESCALATION})", sets the Status token to "${STATUS.inProgress}" (your note stays behind it) and writes ${STATE_DIR}/<id>.json, so the next run resumes the row on the engine profile.${verifyFailed.size ? ` A row below that carries its own "reason:" takes that text in place of "${BATCH_ESCALATION}", in the command and in the marker.` : ""} Then "git add TODO_WORKFLOW.md ${STATE_DIR}" and commit: ${commitWithTrailer("docs: TODO <id> left for batch-review, escalated to loop", "<id>", "batch-notes")}. Never --amend. ${pushText("<that branch>")}
${items.map((r, i) => `${i + 1}. ${r.taskId} on ${r.branch}: ${left.get(r.taskId).join("; ")} | base ${r.baseCommit}${verifyFailed.has(r.taskId) ? ` | reason: ${VERIFY_ESCALATION}` : ""}`).join("\n")}
Then switch back to the branch you started on, run "git status --short" and answer: commits = the short hashes you made; ok = true only when every row got its note and its escalation and the status output is empty.`,
    { label: "close:batch", phase: "Close", model: MODELS.batch.close, effort: EFFORTS.batch.close, schema: BATCH_NOTES_SCHEMA },
  );
}
// The row a batch finding belongs to; one that names no row of the batch counts for the last.
const batchRowId = (rows, id) => (rows.some((r) => r.taskId === id) ? id : rows[rows.length - 1].taskId);
// Which batch findings stay open after the fix stage, per row. f: the fix stage's answer, or null when it returned nothing.
function batchLeftovers(rows, blocking, f) {
  const left = new Map();
  const add = (id, text) => {
    const key = batchRowId(rows, id);
    if (!left.has(key)) left.set(key, []);
    left.get(key).push(text);
  };
  if (!f) {
    for (const b of blocking) add(b.taskId, `${findingKey(b)} ${b.issue} (the batch fix returned nothing)`);
    return left;
  }
  for (const d of f.notFixed || []) {
    const b = blocking.find((x) => findingKey(x) === d.key);
    add(b ? b.taskId : null, `${d.key} ${b ? b.issue : ""} (not fixed: ${d.reason})`.replace(/\s+\(/, " ("));
  }
  for (const b of unaccounted(blocking, f)) add(b.taskId, `${findingKey(b)} ${b.issue} (${UNACCOUNTED})`);
  if (!f.testsPassed) for (const id of new Set(blocking.map((b) => b.taskId))) add(id, "affected tests failed after the batch fix");
  return left;
}
// A blocking finding the fix stage named under neither fixed nor notFixed counts as not fixed.
const UNACCOUNTED = "the fix stage did not report it fixed";
function unaccounted(blocking, f) {
  const named = new Set([...(f.fixed || []), ...(f.notFixed || []).map((d) => d.key)]);
  const seen = new Set();
  return blocking.filter((b) => {
    const k = findingKey(b);
    if (named.has(k) || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function closeLight(p, outcome) {
  const statusCell = outcome.status === STATUS.blocked ? `${STATUS.blocked} ${outcome.reason}` : outcome.status;
  const subject =
    outcome.status === STATUS.finished ? "finished, pending merge" : outcome.status === STATUS.blocked ? "blocked" : "not started";
  return agent(
    `${COMMON_LIGHT}

Stage: close. Record the outcome of task ${p.taskId} (light profile "${p.profile}"): a one-line TODO note, nothing else. You are the only stage that edits TODO_WORKFLOW.md.
Branch ${p.branch}. If you are not on it and it exists, switch to it first. If you are on main and it does not exist, do not commit: return ok false. Outcome: ${JSON.stringify(outcome)}
${TESTS_FAILED_RULE}
1. Run "git log -1 --format=%h" first: that is the head the note names.
2. TODO_WORKFLOW.md, row ${p.taskId}: set Status to "${statusCell}" followed by ONE line: the result in a few words and "head <that hash>"${outcome.status === STATUS.todo ? ", and why the loop stopped" : ""}. Under 25 words. Do not touch other rows. No docs/handoff.md entry, no reusable patterns, no other file.
3. ${
      outcome.keepState
        ? `Keep the loop's resume state: do NOT remove ${statePath(p.taskId)} or ${stateDir(p.taskId)}. The row is blocked, and the owner resumes it by its task id from that state once the blocker is cleared. Commit the TODO edit alone in one commit:`
        : `Remove the loop's resume state, which must never reach main: "git rm -r -q --ignore-unmatch ${statePath(p.taskId)} ${stateDir(p.taskId)}". Commit the TODO edit and the removal in one commit:`
    } ${commitWithTrailer(`docs: TODO ${p.taskId} ${subject}`, p.taskId, "close")}. Never --amend. Leave "git status" empty. ${pushText(p.branch)}
4. After the commit command has returned, run "git status --short" and "git log -1 --format=%h". commit = that hash; ok = true only when the status output is empty and the hash is the commit you just made.`,
    { label: `close:${p.taskId}`, phase: "Close", model: MODELS[p.profile].close, effort: EFFORTS[p.profile].close, schema: CLOSE_SCHEMA },
  );
}

// With engineAlone, a light row escalated after another row stops the session; this stage writes the escalation to
// the row's state so the next session's plan returns it and the row resumes on engine.
const ESCALATION_SCHEMA = { type: "object", properties: { ok: { type: "boolean" }, pushError: PUSH_ERROR }, required: ["ok"] };
async function recordEscalation(p, lightProfile) {
  return agent(
    `${COMMON_LIGHT}

Stage: escalate. Record that task ${p.taskId} needs the engine profile; nothing else. Edit no file except the state file below.
Branch ${p.branch} (already checked out). The light build stopped before editing: ${JSON.stringify(p.escalated)}.
${checkpoint(p, "escalate")}
Then run "git status --short": ok = true only when the commit was made and the status output is empty.`,
    { label: `escalate:${p.taskId}`, phase: "Build", model: MODELS[lightProfile].close, effort: EFFORTS[lightProfile].close, schema: ESCALATION_SCHEMA },
  );
}

// ---------- failed tests never close a row as finished ----------
// A build that reported failing tests (testsPassed false, or a failingTests entry) marks the row with p.failingTests;
// only a later stage that ran the tests and saw them pass clears it: a fix stage with testsPassed true, or a
// correctness lens that ran the tests and passed. A finished outcome of a marked row becomes "[BLOCKED] tests failed:
// <tests>" with the state kept for resume (NTF-03, 2026-12-15: a light build's lifecycle test failed and the close
// still wrote "passes locally"). This is control flow, not prompt text: the close stage never sees "finished" then.
function failedTests(r) {
  if (!r) return null;
  const named = Array.isArray(r.failingTests) ? r.failingTests.filter(Boolean) : [];
  if (named.length) return named;
  return r.testsPassed === false ? ["(the build named no failing test)"] : null;
}
function guardFailedTests(p, outcome) {
  if (!p.failingTests) return outcome;
  if (outcome.status !== STATUS.finished) return { ...outcome, failingTests: p.failingTests };
  return { ...outcome, status: STATUS.blocked, reason: `tests failed: ${p.failingTests.join(", ")}`, failingTests: p.failingTests, keepState: true };
}

// ---------- the target repo's verify skill ----------
// A repo may carry its own check of the running result at VERIFY_SKILL. When it does and the diff changes behavior or
// screens, the verify stage follows it after the last review or fix, so it sees the code that would be closed. As with
// failed tests, the gate is control flow: a finished outcome becomes "[BLOCKED] verify failed: ..." unless the stage
// passed, and a stage that returned nothing or ran no check did not pass. The state is kept. When the stage recorded
// verifyFailures in it, a resume builds and measures again with them in the build prompt; otherwise it runs verify
// again. A mechanical row the batch fix changed after its close is verified again. With no verify skill nothing runs, and the row's "verify" field says so.
// For the stages that write code. Empty with no verify skill, so their prompts stay as they were.
function verifySkillText(p) {
  if (!p || !p.verifySkill) return "";
  const failed = p.verifyFailures && p.verifyFailures.length ? ` It failed on this row's last attempt: ${p.verifyFailures.join("; ")}. Fix the cause in the code.` : "";
  return `\nA later stage checks this work with the repo's verify skill.${failed} Do not edit anything under ${VERIFY_DIR}/ unless the TODO row asks for it.`;
}
// closedRow: the row is closed and its state removed, so the stage switches to its branch and writes no checkpoint.
async function verify(p, closedRow = false) {
  return agent(
    `${COMMON_LIGHT}

Stage: verify. Run the repo's own verify skill on task ${p.taskId} and report what you saw. You check; you do not fix.
${closedRow ? `Note "git branch --show-current", then "git switch ${p.branch}"; end on the branch you started on.` : `Branch ${p.branch} (already checked out).`} Task row: ${p.taskRow}
Diff: "git diff ${p.baseCommit}..HEAD -- . ${EXCLUDE_STATE}".
First run "git diff --name-only ${p.baseCommit}..HEAD -- ${VERIFY_DIR}". When it lists a file and the task row does not ask for a change to the verify skill, that is a failure: name the file.
Read ${VERIFY_SKILL} and follow it yourself, for the behavior and screens this diff changes. Files it points to are relative to its directory.
- Run the tests a step of the skill names, and no others: the build and the review ran the row's tests. Only when a step runs the repo's whole test suite, replace that step with the affected tests and list it under ran, also when the rule picks none (CI covers them). ${affectedText(p)}
- ran lists only steps of the skill that you ran, each with what you saw. The git diff check above is not one, and neither is a note that something was not run, except for a whole-suite step you replaced as above.
- A step that does not apply to this diff goes under skipped with the reason. A step that applies and cannot run (missing tool, the app does not start) is a failure, not a skip.
- Edit no source, test or doc, and commit nothing${closedRow ? "" : " but the checkpoint"}. Put screenshots and other output under ${scratchDir(p.taskId)}/. Stop every server or process you started, and only those. Leave "git status" as you found it.
verdict: pass only when every step that applies ran and you saw the result the skill asks for. Reading the code is not a check. On fail, failures holds at least one entry; each is one short line: what you did, what you expected, what you saw. Your answer is committed to the repo. Never copy a secret, token, cookie, password, environment value or personal data into it; write <redacted>.${closedRow ? "" : "\n" + checkpoint(p, "verify", "verifyFailures to the failures list you return ([] on pass)")}`,
    { label: `verify:${p.taskId}`, phase: "Verify", model: MODELS.verify.verify, effort: EFFORTS.verify.verify, schema: VERIFY_SCHEMA },
  );
}
// The text goes into a TODO table cell: one line, no "|", at most 200 characters.
const cellText = (t) => {
  const s = String(t).replace(/\s+/g, " ").replace(/\|/g, "/").trim();
  return s.length > 200 ? `${s.slice(0, 199)}…` : s;
};
// null when the stage passed, else what was wrong.
function verifyProblems(v) {
  if (!v) return ["the verify stage returned nothing"];
  const named = (v.failures || []).filter(Boolean).map(cellText);
  if (named.length) return named;
  if (v.verdict !== "pass") return ["the stage named no failure"];
  return (v.ran || []).length ? null : ["no check of the verify skill ran"];
}
async function runVerify(p, closedRow = false) {
  const v = await retryOnce(`verify:${p.taskId}`, () => verify(p, closedRow));
  pushNote("verify", v);
  const problems = verifyProblems(v);
  p.verify = problems ? `failed: ${problems.join("; ")}` : `passed (${v.ran.length} check${v.ran.length === 1 ? "" : "s"})`;
  return problems;
}
// Every finished outcome passes through here before its close. The measure excuses a row only when nothing can have
// changed since: no fix round in this run, and no earlier run of the row (its fix rounds are not counted here).
async function guardVerify(p, m, outcome, fixRounds) {
  if (outcome.status !== STATUS.finished || !p.verifySkill) return outcome;
  const changed = typeof m.behaviorChanged === "boolean" ? m.behaviorChanged : !m.docsOnly;
  if (!changed && !fixRounds && !p.resuming) {
    p.verify = "not needed: only docs or tests changed";
    return outcome;
  }
  const problems = await runVerify(p);
  if (!problems) return outcome;
  return { ...outcome, status: STATUS.blocked, reason: `verify failed: ${problems.join("; ")}`, keepState: true };
}
function verifyReport(p) {
  if (p.verify) return p.verify;
  if (p.verifySkill) return "not run: the row stopped before verify";
  return p.verifySkill === null ? `not run: the repo has no ${VERIFY_SKILL}` : "not run: the planner did not say whether the repo has a verify skill";
}

// Called on EVERY exit after plan succeeded, so no row is left "[IN PROGRESS]" with no handoff entry.
async function closeIfPossible(p, sp, outcome, results) {
  outcome = guardFailedTests(p, outcome);
  const c = isLight(p.profile) ? await closeLight(p, outcome) : await close(p, sp, outcome);
  if (!c || !c.ok) log(`close failed on ${p.taskId}; the row stays [IN PROGRESS] and the planner will offer to resume it next run`);
  results.push({
    taskId: p.taskId,
    branch: p.branch,
    status: outcome.status,
    reason: outcome.reason || null,
    fixRounds: outcome.rounds || 0,
    closed: Boolean(c && c.ok),
    profile: p.profile || "engine",
    flow: flowOf(p.profile || "engine"),
    profileReason: p.profileReason || null,
    escalated: p.escalated || null,
    verify: verifyReport(p),
  });
  log(`verify on ${p.taskId}: ${verifyReport(p)}`);
  if (c && c.pushError) log(`push after close failed on ${p.taskId}: ${c.pushError}`);
  return c;
}

// ---------- review rounds: the engine's refute -> arbiter -> fix cycle ----------
async function reviewRounds(p, sp, m) {
  let round = 1;
  let blocking = [];
  const advisory = [];
  const disputes = new Map(); // finding key -> fixer's reason, from the previous round
  const dismissed = new Set();
  const upheld = new Set(); // finding keys the arbiter ruled on and kept: the fixer may not dispute them a second time
  let carriedLenses = [];
  let passed = false;
  let failedReason = null;
  while (round <= MAX_FIX_ROUNDS + 1) {
    const lenses = lensesFor(round, m, carriedLenses);
    // The adversary writes (and maybe deletes) a test file, so it runs after the others rather than
    // alongside the correctness lens, which runs tests on the same tree.
    const readers = lenses.filter((l) => l !== "adversary");
    const votes = (
      await parallel(readers.map((lens) => () => retryOnce(`refute:${lens}`, () => refute(p, sp, m, lens, round)).then((v) => (v ? { ...v, lens } : null))))
    ).filter(Boolean);
    if (lenses.includes("adversary")) {
      const v = await refute(p, sp, m, "adversary", round);
      if (v) votes.push({ ...v, lens: "adversary" });
    }
    if (p.failingTests && votes.some((v) => v.lens === "correctness" && v.testsRan && v.verdict === "pass")) p.failingTests = null;
    if (!votes.length) {
      failedReason = `refute stage returned nothing in round ${round}`;
      break;
    }
    if (votes.length < lenses.length) log(`round ${round}: ${lenses.length - votes.length} of ${lenses.length} lenses returned nothing`);
    const correctness = votes.find((v) => v.lens === "correctness");
    if (correctness) log(`round ${round}: base check ${correctness.baseCheck || "not reported"}`);
    const merged = merge(votes);
    advisory.push(...merged.advisory);
    blocking = merged.blocking.filter((f) => !dismissed.has(findingId(f)));
    if (merged.uncitedFails.length === 1) log(`round ${round}: ${merged.uncitedFails[0]} failed without a citation; one vote does not block`);

    // A finding the fixer disputed last round that came back goes to the arbiter once.
    const reappeared = blocking.filter((f) => disputes.has(findingKey(f)));
    if (reappeared.length) {
      const a = await arbiter(p, reappeared.map((f) => ({ finding: f, reason: disputes.get(findingKey(f)) })));
      for (const r of a ? a.rulings : []) {
        if (r.ruling === "dismissed") {
          for (const f of reappeared) if (findingKey(f) === r.key) dismissed.add(findingId(f));
          advisory.push({ file: r.key.split(":")[0], line: null, issue: `arbiter dismissed: ${r.reason}`, fix: "none", lens: "arbiter" });
        } else upheld.add(r.key);
      }
      blocking = blocking.filter((f) => !dismissed.has(findingId(f)));
      log(`arbiter ruled on ${reappeared.length}: ${a ? a.rulings.filter((r) => r.ruling === "dismissed").length : 0} dismissed`);
    }

    if (!blocking.length) {
      passed = true;
      break;
    }
    carriedLenses = [...new Set(blocking.map((f) => f.lens))];
    log(`refute round ${round} on ${p.taskId}: ${blocking.length} blocking, ${advisory.length} advisory`);
    if (round > MAX_FIX_ROUNDS) break;
    const f = await fix(p, sp, blocking, round, blocking.filter((b) => upheld.has(findingKey(b))).map(findingKey));
    disputes.clear();
    if (f && f.testsPassed === true) p.failingTests = null;
    if (f) for (const d of f.notFixed) disputes.set(d.key, d.reason);
    if (f && f.notFixed.length) log(`fixer disputed ${f.notFixed.length}: ${f.notFixed.map((d) => d.key).join(", ")}`);
    if (!f) log(`fix stage returned nothing in round ${round}; re-refuting the tree as it is`);
    round++;
  }
  return { passed, failedReason, rounds: Math.max(0, round - 1), advisory, blocking, disputes };
}

// Closes the row from a finished review; returns the reason the run stops, or null to go on.
async function closeReviewed(p, sp, m, r, results) {
  if (r.failedReason) {
    await closeIfPossible(p, sp, { status: STATUS.blocked, reason: r.failedReason, rounds: r.rounds, advisory: r.advisory.slice(0, 8) }, results);
    return `${r.failedReason} on ${p.taskId}`;
  }
  const reviewed = guardFailedTests(p, r.passed
    ? { status: STATUS.finished, rounds: r.rounds, advisory: r.advisory.slice(0, 8), disputed: [...r.disputes.entries()].map(([k, v]) => `${k}: ${v}`) }
    : {
        status: STATUS.blocked,
        reason: `still failing review after ${MAX_FIX_ROUNDS} fix rounds`,
        rounds: r.rounds,
        advisory: r.advisory.slice(0, 8),
        remainingBlocking: r.blocking.map((f) => `${findingKey(f)} ${f.issue}`),
      });
  const outcome = await guardVerify(p, m, reviewed, r.rounds);
  await closeIfPossible(p, sp, outcome, results);
  if (!r.passed) return `refute still failing after ${MAX_FIX_ROUNDS} fix rounds on ${p.taskId}`;
  if (outcome.status !== STATUS.finished) return `${outcome.reason} on ${p.taskId}`;
  log(`closed ${p.taskId} after ${r.rounds} fix round(s)`);
  return null;
}

const tailBudgetShort = () => budget.total && budget.remaining() < TAIL_BUDGET;
const tailBudgetReason = (where) =>
  `budget: ${Math.round(budget.remaining() / 1000)}k left before ${where}, under the ${TAIL_BUDGET / 1000}k the build-refute-fix-close tail needs`;
const BUILT_EARLIER = { ok: true, commits: [], testsPassed: true, lintPassed: true, deviations: [], blockedReason: null };
const pushNote = (stage, r) => r && r.pushError && log(`push after ${stage} failed: ${r.pushError}`);

// ---------- one row, engine profile ----------
// done: the stages the row's state records as complete. plan, spec and build are never redone; scout and measure
// answers are reused from the state; review rounds start over.
async function runEngine(p, done, results) {
  const art = isObj(p.artifacts) ? p.artifacts : {};
  let sp;
  if (done.has("spec")) {
    sp = {
      specPath: typeof art.spec === "string" ? art.spec : `${stateDir(p.taskId)}/spec.md`,
      docsChanged: [],
      unverifiedApis: [],
      verifyCommands: Array.isArray(art.verifyCommands) ? art.verifyCommands : [],
      stopReason: null,
    };
    log(`spec recorded complete: reusing ${sp.specPath}`);
  } else {
    let s;
    if (done.has("scout")) {
      s = { recordedIn: `${stateDir(p.taskId)}/scout.json`, note: "read that file for the scout's locations" };
      log("scout recorded complete: the spec reads its scout.json");
    } else {
      s = await retryOnce("scout", () => scout(p));
      if (!s) {
        await closeIfPossible(p, null, { status: STATUS.todo, reason: "scout stage returned nothing", rounds: 0, advisory: [] }, results);
        return `scout failed on ${p.taskId}`;
      }
      pushNote("scout", s);
    }
    sp = await spec(p, s);
    if (!sp || sp.stopReason) {
      const reason = sp ? sp.stopReason : "spec stage returned nothing";
      await closeIfPossible(p, sp, { status: STATUS.todo, reason, rounds: 0, advisory: [] }, results);
      return `spec stopped on ${p.taskId}: ${reason}`;
    }
    pushNote("spec", sp);
    log(`spec at ${sp.specPath}; docs changed: ${sp.docsChanged ? sp.docsChanged.length : 0}; unverified APIs: ${sp.unverifiedApis.length}`);
  }

  let hasResearch = done.has("research");
  if (!done.has("build") && !hasResearch) {
    if (sp.unverifiedApis.length) {
      const r = await retryOnce("research", () => research(p, sp));
      hasResearch = Boolean(r);
      if (r && r.unverifiedRemaining.length) log(`still unverified after research: ${r.unverifiedRemaining.join(", ")}`);
      pushNote("research", r);
    } else {
      log("research skipped: nothing unverified");
    }
  }

  // A build recorded with failing tests is what blocked the row: a resume builds again, so the tests run again.
  if (done.has("build") && failedTests({ failingTests: art.failingTests })) {
    log(`build of ${p.taskId} was recorded with failing tests (${art.failingTests.join(", ")}): building again`);
    done.delete("build");
  }
  if (done.has("build")) {
    log(`build recorded complete on ${p.taskId}: not rebuilding`);
  } else {
    if (tailBudgetShort()) {
      const reason = tailBudgetReason("build");
      await closeIfPossible(p, sp, { status: STATUS.todo, reason, rounds: 0, advisory: [] }, results);
      return reason;
    }
    const b = await build(p, sp, hasResearch);
    if (!b || !b.ok) {
      const reason = b ? b.blockedReason || "builder reported not ok" : "build stage returned nothing";
      // An engine build only starts after its spec is recorded, so completedStages always holds work worth resuming
      // here: the row keeps its state on the branch, and the planner resumes it when the owner names the task.
      await closeIfPossible(p, sp, { status: STATUS.blocked, reason, rounds: 0, advisory: [], keepState: true }, results);
      return `build blocked on ${p.taskId}: ${reason} (state kept on ${p.branch}: clear the blocker, then run the loop with task ${p.taskId} to resume at build)`;
    }
    pushNote("build", b);
    p.failingTests = failedTests(b);
    log(`built ${p.taskId}: ${b.commits.length} commits, tests ${b.testsPassed ? "pass" : "FAIL"}, lint ${b.lintPassed ? "pass" : "FAIL"}${p.failingTests ? ` (failing: ${p.failingTests.join(", ")})` : ""}`);
  }

  let m = done.has("measure") && isObj(art.measure) ? art.measure : null;
  if (!m) m = (await retryOnce("measure", () => measure(p))) || { filesChanged: 0, linesChanged: 0, docsOnly: false, touchesTrustBoundary: true, trustPaths: [] };
  pushNote("measure", m);
  log(`diff: ${m.filesChanged} files, ${m.linesChanged} lines${m.docsOnly ? ", docs only" : ""}${m.touchesTrustBoundary ? ", trust boundary" : ""}`);

  return closeReviewed(p, sp, m, await reviewRounds(p, sp, m), results);
}

// ---------- one row, light profile ----------
// Returns {stop} (the reason the run stops, or null) or {escalate} (rerun the row as engine).
async function runLight(p, done, results, batchRows) {
  const art = isObj(p.artifacts) ? p.artifacts : {};
  const sp = lightSpec(p);
  // A build recorded with failing tests is what blocked the row: a resume builds again, so the tests run again.
  if (done.has("build") && failedTests({ failingTests: art.failingTests })) {
    log(`build of ${p.taskId} was recorded with failing tests (${art.failingTests.join(", ")}): building again`);
    done.delete("build");
  }
  if (done.has("build")) {
    log(`build recorded complete on ${p.taskId}: not rebuilding`);
  } else {
    if (tailBudgetShort()) {
      const reason = tailBudgetReason("build");
      await closeIfPossible(p, sp, { status: STATUS.todo, reason, rounds: 0, advisory: [] }, results);
      return { stop: reason };
    }
    const b = await lightBuild(p);
    if (b && b.escalate) return { escalate: b.escalateReason || "the light builder asked for the engine profile" };
    if (!b || !b.ok) {
      const reason = b ? b.blockedReason || "builder reported not ok" : "build stage returned nothing";
      await closeIfPossible(p, sp, { status: STATUS.blocked, reason, rounds: 0, advisory: [] }, results);
      return { stop: `build blocked on ${p.taskId}: ${reason}` };
    }
    pushNote("build", b);
    p.failingTests = failedTests(b);
    log(`built ${p.taskId} (${p.profile}): ${b.commits.length} commits, tests ${b.testsPassed ? "pass" : "FAIL"}, lint ${b.lintPassed ? "pass" : "FAIL"}${p.failingTests ? ` (failing: ${p.failingTests.join(", ")})` : ""}`);
  }

  // Every light profile, fix included, is measured: safety valve 2 must see the diff before any light review.
  let m = done.has("measure") && isObj(art.measure) ? art.measure : null;
  if (!m) m = (await retryOnce("measure", () => lightMeasure(p))) || { filesChanged: 0, linesChanged: 0, docsOnly: false, touchesTrustBoundary: true, trustPaths: [], ddlFiles: [] };
  pushNote("measure", m);
  const ddl = Array.isArray(m.ddlFiles) ? m.ddlFiles : [];
  log(`diff: ${m.filesChanged} files, ${m.linesChanged} lines${m.docsOnly ? ", docs only" : ""}${m.touchesTrustBoundary ? ", trust boundary" : ""}${ddl.length ? `, DDL in ${ddl.join(", ")}` : ""}`);
  if (m.touchesTrustBoundary || ddl.length) {
    // Under usage pressure the engine lenses do not start: the row keeps its state and the next run reviews it.
    if (opts.usagePressure) return { stop: `usage pressure: ${p.taskId} needs the full engine review (trust boundary or DDL in its light diff) and is left for the next run; its build is recorded (${opts.usagePressure})` };
    // Safety valve 2: a light row that reached DDL or a trust boundary gets the full engine lenses now, not in the batch.
    log(`${p.taskId}: trust boundary or DDL on a light row; running the full engine review now`);
    return { stop: await closeReviewed(p, sp, m, await reviewRounds(p, sp, m), results), fullReview: true };
  }

  let outcome = { status: STATUS.finished, rounds: 0, advisory: [] };
  if (p.profile === "fix") {
    const row = { taskId: p.taskId, taskRow: p.taskRow, branch: p.branch, baseCommit: p.baseCommit, head: "HEAD" };
    const r = await retryOnce(`review:${p.taskId}`, () => lightReview([row], { model: MODELS.fix.review, effort: EFFORTS.fix.review }, p));
    const blocking = r ? (r.blocking || []).filter((f) => f.file && f.file !== "unknown") : [];
    if (!r) log(`review returned nothing on ${p.taskId}; closing without it`);
    else log(`review on ${p.taskId}: ${r.verdict}, ${blocking.length} blocking`);
    outcome.advisory = r ? (r.advisory || []).slice(0, 6) : [{ file: "-", issue: "the reviewer returned nothing", fix: "review by hand" }];
    if (blocking.length) {
      const f = await lightFix([row], blocking, { model: MODELS.fix.fix, effort: EFFORTS.fix.fix }, p);
      outcome.rounds = 1;
      if (f && f.testsPassed) p.failingTests = null;
      const notFixed = f
        ? [...(f.notFixed || []), ...unaccounted(blocking, f).map((b) => ({ key: findingKey(b), reason: UNACCOUNTED }))]
        : blocking.map((b) => ({ key: findingKey(b), reason: "fix stage returned nothing" }));
      if (!f || !f.testsPassed || notFixed.length) {
        outcome = {
          status: STATUS.blocked,
          reason: !f ? "fix stage returned nothing" : !f.testsPassed ? "affected tests fail after the review fix" : "review findings left unfixed",
          rounds: 1,
          advisory: outcome.advisory,
          remainingBlocking: notFixed.map((d) => `${d.key}: ${d.reason}`),
        };
      }
    }
  }
  outcome = await guardVerify(p, m, guardFailedTests(p, outcome), outcome.rounds);
  const c = await closeIfPossible(p, sp, outcome, results);
  if (outcome.status !== STATUS.finished) return { stop: `${outcome.reason} on ${p.taskId}` };
  if (p.profile === "mechanical" && opts.batchReview !== false)
    batchRows.push({ taskId: p.taskId, taskRow: p.taskRow, branch: p.branch, baseCommit: p.baseCommit, head: c && c.commit ? c.commit : p.branch, verifySkill: p.verifySkill });
  log(`closed ${p.taskId} (${p.profile})`);
  return { stop: null };
}

// ---------- the loop ----------
if (opts.dryRun) {
  log(`dry run: no agents launched; models ${JSON.stringify(M)}; maxFixRounds ${MAX_FIX_ROUNDS}; scratch ${opts.scratch}`);
  const out = { tasks: [], stoppedBecause: "dry run", next: "Run without dryRun to build.", models: M, efforts: E, profiles: { models: MODELS, efforts: EFFORTS } };
  // {"dryRun":true,"classify":["row text", ...]} shows what --profile auto would pick, without launching anything:
  // the row's flow label when it has one, else the flow picker's answer, and the profile that flow maps to.
  if (Array.isArray(opts.classify))
    out.classified = opts.classify.map((row) => {
      const label = parseFlowLabel(row);
      const f = label ? { flow: label.flow, reason: `flow label in the row${label.reason ? ` (${label.reason})` : ""}` } : pickFlow(row);
      return { row, flow: f.flow, labeled: Boolean(label), profile: flowProfile(f.flow, row), why: f.reason };
    });
  return out;
}

const results = [];
const batchRows = []; // mechanical rows built and closed this run, waiting for the one batch review
let stoppedBecause = null;
for (let n = 0; n < opts.maxTasks; n++) {
  if (budget.total && budget.remaining() < MIN_BUDGET_PER_TASK) {
    stoppedBecause = `budget: ${Math.round(budget.remaining() / 1000)}k left, under the ${MIN_BUDGET_PER_TASK / 1000}k a task needs`;
    break;
  }

  const p = await plan(results.map((r) => r.taskId));
  if (!p) {
    stoppedBecause = "planner returned nothing";
    break;
  }
  if (p.staleBlocked) {
    // A crashed earlier run left a row the planner cannot safely resume; hand it to a human instead of skipping it forever.
    const stale = { taskId: p.staleBlocked.taskId, branch: p.staleBlocked.branch || p.branch || "(unknown)", resuming: false };
    const c = await closeIfPossible(stale, null, { status: STATUS.blocked, reason: `stale in-progress row: ${p.staleBlocked.reason}`, rounds: 0, advisory: [] }, results);
    stoppedBecause =
      c && c.ok
        ? `stale [IN PROGRESS] row ${p.staleBlocked.taskId} closed as BLOCKED: ${p.staleBlocked.reason}`
        : `stale [IN PROGRESS] row ${p.staleBlocked.taskId} could not be closed; mark it by hand: ${p.staleBlocked.reason}`;
    break;
  }
  if (!p.taskId) {
    stoppedBecause = p.stopReason || "no eligible task";
    break;
  }
  // The schema cannot require these only when a task was picked, so check them here.
  p.docsToRead = p.docsToRead || [];
  p.leftForThisTask = p.leftForThisTask || [];
  p.verifyFailures = isObj(p.artifacts) && Array.isArray(p.artifacts.verifyFailures) ? p.artifacts.verifyFailures.filter(Boolean) : [];
  // A row that "flow.mjs escalate" sent back (CI failed twice, a blocking batch-review finding) says so in its label.
  const label = rowLabel(p);
  if (!p.escalated && label && label.flow === "loop" && /^escalated:/i.test(label.reason)) p.escalated = label.reason.replace(/^escalated:\s*/i, "") || "escalated";
  const pick = chooseProfile(p);
  p.profile = pick.profile;
  p.profileReason = pick.why;
  if (!p.branch || !p.baseCommit) {
    const reason = `planner picked ${p.taskId} without ${!p.branch ? "a branch" : "a base commit"}`;
    await closeIfPossible({ ...p, branch: p.branch || "(unknown)" }, null, { status: STATUS.todo, reason, rounds: 0, advisory: [] }, results);
    stoppedBecause = reason;
    break;
  }
  pushNote("plan", p);
  let done = new Set(Array.isArray(p.completedStages) ? p.completedStages : []);
  log(`task ${p.taskId} on ${p.branch} (base ${String(p.baseCommit).slice(0, 7)})${p.resuming ? `, resuming after ${[...done].join(", ") || "plan"}` : ""}`);
  log(`flow ${flowOf(p.profile)}, profile ${p.profile}: ${p.profileReason}`);
  if (p.profile === "engine" && done.has("build") && !done.has("spec")) {
    // An engine build is never recorded without its spec, so this build ran on a light profile (the row was escalated
    // afterwards, or its label was flipped to loop). The engine keeps the plan and the commits and starts at scout.
    log(`${p.taskId}: the recorded build ran on a light profile; the engine keeps its commits and starts at scout`);
    done = new Set(["plan"]);
  }
  if (done.has("build") && p.verifyFailures.length) {
    // Measured again too: the new code may reach DDL or a trust boundary that the old diff did not.
    log(`${p.taskId} was recorded with a failed verify (${p.verifyFailures.join("; ")}): building and measuring again`);
    done.delete("build");
    done.delete("measure");
  }
  if (opts.usagePressure && p.profile === "engine") {
    // A loop session never starts when it would hit the limit. The plan commit stays, so the next run resumes the row.
    stoppedBecause = `usage pressure: loop row ${p.taskId} not started (${opts.usagePressure}); its plan is committed and the next run resumes it`;
    break;
  }
  if (opts.engineAlone && p.profile === "engine" && n > 0) {
    // The plan stage already committed the row's state, so the next session's plan resumes it at the next stage.
    stoppedBecause = `engine row ${p.taskId} left for its own session (its plan is committed; the next session resumes it)`;
    break;
  }

  let stop;
  if (isLight(p.profile)) {
    const r = await runLight(p, done, results, batchRows);
    if (r.escalate) {
      // Safety valve 1: the light builder found risky work before editing; the plan stays, the rest reruns as engine.
      log(`escalated ${p.taskId} to engine: ${r.escalate}`);
      p.escalated = r.escalate;
      p.profile = "engine";
      p.profileReason = `escalated by the light build: ${r.escalate}`;
      if ((opts.engineAlone && n > 0) || opts.usagePressure) {
        // An engine row runs alone, and under usage pressure not at all: record the escalation on the branch and
        // leave the row for the next session.
        const e = await recordEscalation(p, pick.profile);
        const recorded = `escalated: ${r.escalate}; ${e && e.ok ? "recorded in its state file" : "state NOT updated, the next run reclassifies it"}`;
        stoppedBecause = opts.usagePressure ? `usage pressure: loop row ${p.taskId} not started (${recorded}; ${opts.usagePressure})` : `engine row ${p.taskId} left for its own session (${recorded})`;
        break;
      }
      stop = await runEngine(p, new Set([...done].filter((s) => s === "plan")), results);
    } else stop = r.stop;
  } else {
    stop = await runEngine(p, done, results);
  }
  if (stop) {
    stoppedBecause = stop;
    break;
  }
  if (opts.engineAlone && p.profile === "engine" && n + 1 < opts.maxTasks) {
    stoppedBecause = `engine row ${p.taskId} ran alone in its session`;
    break;
  }
}
if (!stoppedBecause) stoppedBecause = `reached maxTasks=${opts.maxTasks}`;

// ---------- the batch review: one read-only review over every mechanical row, then one fix stage ----------
let batch = null;
if (batchRows.length) {
  const ids = batchRows.map((r) => r.taskId);
  if (tailBudgetShort()) {
    batch = { rows: ids, skipped: tailBudgetReason("the batch review") };
  } else {
    const review = await retryOnce("review:batch", () => lightReview(batchRows, { model: MODELS.batch.review, effort: EFFORTS.batch.review }));
    batch = { rows: ids, review: null, fix: null };
    if (!review) {
      batch.skipped = "batch review returned nothing; review these rows by hand";
    } else {
      const blocking = (review.blocking || []).filter((f) => f.file && f.file !== "unknown");
      batch.review = { verdict: review.verdict, blocking: blocking.map((f) => `${f.taskId} ${findingKey(f)} ${f.issue}`), advisory: (review.advisory || []).map((f) => `${f.taskId} ${findingKey(f)} ${f.issue}`) };
      log(`batch review over ${ids.join(", ")}: ${review.verdict}, ${blocking.length} blocking`);
      if (blocking.length) {
        const f = await lightFix(batchRows, blocking, { model: MODELS.batch.fix, effort: EFFORTS.batch.fix });
        batch.fix = f ? { fixed: f.fixed, notFixed: f.notFixed, commits: f.commits, testsPassed: f.testsPassed } : { error: "batch fix returned nothing" };
        log(`batch fix: ${f ? `${f.fixed.length} fixed, ${f.notFixed.length} not fixed, tests ${f.testsPassed ? "pass" : "FAIL"}` : "returned nothing"}`);
        if (f) pushNote("batch fix", f);
        const left = batchLeftovers(batchRows, blocking, f);
        // The fix changed these rows after their verify, so the earlier pass no longer counts. A row already in left
        // goes back to the loop flow, which verifies it there.
        const fixedRows = new Set(blocking.map((b) => batchRowId(batchRows, b.taskId)));
        const verifyFailed = new Set();
        for (const row of batchRows.filter((x) => x.verifySkill && fixedRows.has(x.taskId))) {
          const t = results.find((x) => x.taskId === row.taskId);
          if (left.has(row.taskId)) {
            t.verify = "not run again after the batch fix";
            continue;
          }
          const problems = tailBudgetShort() ? [tailBudgetReason("the verify after the batch fix")] : await runVerify(row, true);
          t.verify = problems ? `failed: ${problems.join("; ")}` : row.verify;
          log(`verify on ${row.taskId} after the batch fix: ${t.verify}`);
          if (!problems) continue;
          const reason = `${VERIFY_ESCALATION}: ${problems.join("; ")}`;
          left.set(row.taskId, [reason]);
          verifyFailed.add(row.taskId);
          Object.assign(t, { status: STATUS.blocked, reason }); // until the note below reopens the row
        }
        if (left.size) {
          batch.leftForBatchReview = Object.fromEntries(left);
          const n = await batchNotes(batchRows, left, verifyFailed);
          batch.notes = n ? { ok: n.ok, commits: n.commits } : { ok: false, error: "the batch-notes close returned nothing" };
          log(`batch notes on ${[...left.keys()].join(", ")}: ${n && n.ok ? "written" : "NOT written; see leftForBatchReview in the result"}`);
          if (n && n.ok) {
            // Auto-escalation: the rows are "[IN PROGRESS]" again with a loop label, and the next run builds them on engine.
            batch.escalated = [...left.keys()];
            for (const t of results) if (left.has(t.taskId)) Object.assign(t, { status: STATUS.inProgress, flow: "loop", escalated: verifyFailed.has(t.taskId) ? VERIFY_ESCALATION : BATCH_ESCALATION });
            for (const why of [BATCH_ESCALATION, VERIFY_ESCALATION]) {
              const to = batch.escalated.filter((id) => verifyFailed.has(id) === (why === VERIFY_ESCALATION));
              if (to.length) log(`escalated to the loop flow (${why}): ${to.join(", ")}; the next run resumes them on engine`);
            }
          } else if (verifyFailed.size) {
            stoppedBecause = `${VERIFY_ESCALATION} on ${[...verifyFailed].join(", ")}, and its TODO row still says finished: correct it by hand (${stoppedBecause})`;
          }
          if (n) pushNote("batch notes", n);
        }
      }
    }
  }
}

log(`stopped: ${stoppedBecause}`);
return {
  tasks: results,
  stoppedBecause,
  ...(batch ? { batch } : {}),
  next: "Run again from a fresh session; state is in TODO_WORKFLOW.md and docs/handoff.md.",
};

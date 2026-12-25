# Task profiles

Not every TODO row needs the full build loop. A row that adds a form template doesn't need a spec session, a panel of review lenses and repeated full test runs. This page covers the four profiles the build loop uses, the flow picker that sends each row to the light flow or the full loop, how a cut run picks up again from the branch, and how to run the same flow by hand without the build loop.

The harness side (the usage-window gate and the auto-resume watchdog) is documented in [harness/docs/task-profiles.md](https://github.com/alonbaron/harness/blob/main/docs/task-profiles.md).

## Why

Measured on another project (Spring Boot + React), 14 Dec 2026:

- A light build (Opus at medium effort, one session per task, affected tests only, CI as the gate), run by hand on 6 PRs (#131-#136), took about 5.8% of the 5-hour usage window, $5.0 and 13 minutes per PR for the build alone. #131-#134 passed CI on the first try. #135 failed once because a test class was missing from the local test list, and was fixed 4 minutes later. #136 passed.
- The old full flow (Opus at high effort, a prompt-writing session, the build, a 6-aspect review, a fixer, the full suites run repeatedly) took 21.7%, $20.2 and 45 minutes per PR over 10 PRs.
- Counting the shared batch review (29% of the window, $16.30) and the fixer (12%, $4.82), the light flow comes to about 12.7% and $8.5 per PR.
- The comparison isn't like-for-like: the light rows were template migrations, the full-flow rows engine features. And these numbers come from the hand-run flow, not from the profile code on this page. The engine and mechanical profiles have had real logged runs since 2026-12-15; docs and fix have none yet.
- Sessions that stopped on the usage limit sat idle for hours until someone restarted them by hand. Resuming from the branch, plus the harness watchdog, is the fix for that.

## The four profiles

| Profile | Stages (model, effort) | Local tests | Review | Docs written at close |
|---|---|---|---|---|
| engine | plan (fable, high), scout (haiku, low), spec (fable, medium), research (sonnet, medium), build (opus, medium), measure (haiku, low), refute lenses (sonnet medium; invariants and critic opus high), arbiter (fable, high), fix (opus, high), close (sonnet, low) | lint and format, plus the affected tests; the full suite is CI's job | all refute lenses, up to `maxFixRounds` fix rounds | TODO note, handoff entry, reusable patterns |
| mechanical | plan (sonnet, low), build (opus, medium) from a templated prompt, measure (haiku, low), close (haiku, low) | affected only | none per row; one batch review at the end of the run (opus, high, read-only), then one fix stage (sonnet, medium) | one-line TODO note |
| docs | plan (sonnet, low), build (sonnet, low), measure (haiku, low), close (haiku, low) | none | none | one-line TODO note |
| fix | plan (sonnet, low), build (sonnet, medium: failing test first, then the fix, then affected tests), measure (haiku, low), one reviewer (sonnet, medium), close (haiku, low) | affected only | the one reviewer; one fix stage if it blocks | one-line TODO note |

Every profile adds a verify stage (sonnet, medium) before close when the repo has a [verify skill](#the-repos-verify-skill).

Engine is the pipeline the loop had before profiles, with three changes: its build stage runs on opus instead of sonnet, its spec stage runs at medium effort, and its build, correctness lens and fix stages run the affected tests instead of the full test command (see [Engine tests](#engine-tests)). The mechanical build prompt is filled from the TODO row text, the doc sections the row names, the repo's Commands table and the affected-tests command. There is no spec stage and no separate prompt-writing session.

Under `profile: auto` the plan stage itself runs on sonnet at low effort, because the row's profile isn't known until plan returns and picking a row is mechanical work. An explicit `--profile engine` plans on fable at high effort, as before. This is a deliberate cost saving: under auto, engine rows are planned on sonnet too. A flat plan override (`{"models": {"plan": "opus"}}`, `{"efforts": {"plan": "high"}}`, for example from an existing `.claude/build-loop.json`) still applies to the auto plan stage; a nested `auto` key beats it.

### The spec stage's cost

The first real engine run (row NTF-01 of that project, 2026-12-15) spent most of its session in spec: fable at high effort, 8 minutes, 82 tool calls and about 4.2M input tokens (nearly all cache reads) of the session's 7.6M. Most of that was reading the repo a second time after the scout had already located everything.

Spec now runs on fable at medium effort with a reading budget in its prompt. It reads the doc sections the row names at the line ranges the scout listed, the SoT sections on invariants and the task's domain, and the source ranges the scout listed. It does not grep, glob or browse the repo again, reads each range once, and opens at most 5 files the scout did not list. Plan and arbiter stay on fable at high.

These are priors, not measurements: no spec has been logged at medium yet, so neither the saving nor the effect on spec quality is known. To go back for one repo: `{"efforts": {"spec": "high"}}`.

### Engine tests

The same run's build stage ran the repo's full test command, 912 backend tests, and ended BLOCKED on rows a hand check had left in a shared test database. That contradicts "relevant tests locally, CI is the gate".

Engine's build stage now does what the light profiles do. It runs the lint and format commands, then `affected-tests.mjs --base <baseCommit>`: exit 0 runs the printed commands and nothing else, exit 3 and exit 4 run no tests. Every test file the task created or changed has to be among the tests that ran. The spec's verification commands hold lint and format only. The full suite is CI's job.

### No full suite from any stage

The first version of that rule kept one way out: exit 3 meant "run the full test command once". On the rerun of NTF-01 the diff changed `EvaluationService.java`, whose tests are `EvaluationApiTests` and its neighbours, so the script answered exit 3. The builder ran all 912 backend tests (about 6 minutes), and then the correctness lens and one more lens each ran them again.

Three things changed, for every stage of every profile:

- **The contract.** No exit code of `affected-tests.mjs` means the full suite. When a changed file has no test mapped to it by name, the script answers exit 0 with scope `fallback`: the tests the diff adds or changes, plus the tests beside each unmapped source (see [affected-tests.mjs](#affected-testsmjs)). For the NTF-01 diff that is `WaitingTests` and the 8 test classes of the `evaluation` package. `ReviewService.java`, whose package has no tests, is named as left to CI. Exit 3 now means nothing can be picked locally: the stage runs lint, reports that no test ran, and CI covers it.
- **The prompts.** Build, fix, the fix profile's reviewer and the batch fix carry one rule: never the whole suite. The correctness lens and the engine fix stage don't pick tests again. They run the tests `build.md` names (the build report lists each test command, the classes or files, and how many tests ran), plus any test they add. The adversary runs its one new test. The other lenses run none.
- **The guard.** `hooks/guard.mjs` refuses the command itself (see the README's guard table): Maven `test`, `verify` and the later phases without `-Dtest=`/`-Dit.test=` or `-DskipTests`; Gradle `test`, `check` and `build` without `--tests` or `-x test`; `npm test`, `npm run test` and the pnpm, yarn and bun forms; vitest, jest, pytest and `node --test` with no file argument or name filter. It reads every word of the command, so `sg docker -c "cd backend && ../scripts/test-lock.sh ./mvnw -B test"` is caught. The refusal tells the stage to run the affected-tests command. Lint, format, spotless, build and dependency commands pass.

`ALON_SKILLS_ALLOW_FULL_SUITE=1` in the environment of the claude process switches the guard's rule off. It is for a person who runs a stage by hand and wants the suite. The loop and `autobuild.mjs` never set it, and a stage can't set it for itself: the hook reads its own environment, not the command's.

### The repo's verify skill

A repo can carry its own check of the running result in `.claude/skills/verify/SKILL.md`: start the app, open the screen, call the endpoint. When that file is on the row's branch, every profile runs one more stage, verify (sonnet, medium), after the last review or fix round and before close. The stage reads the skill and follows it for what the diff changes. It fixes nothing.

- **When it runs.** Whenever the diff changes anything besides docs and tests, after any fix round, and on every resumed row. The measure stage reports this as `behaviorChanged`, judged from the changed paths alone, so a pure refactor is verified too.
- **What passes.** A pass verdict with at least one check that ran and no failure named. A step that applies but can't run (a missing tool, an app that doesn't start) is a failure. So is a stage that returns nothing twice.
- **When it fails.** The row closes as `[BLOCKED] verify failed: <what failed>` and keeps its state. Name the row to resume it: the build and the measure run again, with the recorded failures in the build prompt, and the row is verified again. If the stage recorded no failure (it died, or ran no check), only the review and verify run again.
- **After the batch fix.** A mechanical row is closed before the batch review. If the batch fix then changes it, the row is verified again. A failure moves the row back to `[IN PROGRESS]` with the label `(flow: loop - escalated: verify failed after the batch fix)`. If that edit can't be written, the run's result says `[BLOCKED]` and its last line asks you to correct the TODO row by hand.
- **Changes to the skill.** Build and fix stages are told not to edit `.claude/skills/verify/`. A row that changed it without its TODO text asking for that fails verify.
- **Whole-suite steps.** The guard refuses them here too. The stage runs the affected tests instead.
- **No verify skill.** No stage is added and rows close as before. Each row in the run's result has a `verify` field, which then reads `not run: the repo has no .claude/skills/verify/SKILL.md`.

To change the model or effort: `{"models": {"verify": "opus"}, "efforts": {"verify": "high"}}`.

## Rows without a branch name

A `[ ]` row whose Branch cell is empty or `—` used to stop the planner ("Branch column is —"). The planner now names the branch itself when the row is eligible in every other way: `feature/<id in lower case>-<2 to 4 words from the Task cell>`, for example `feature/ntf-01-waiting-counts-read`. It writes the name into the Branch cell in the plan commit.

Checked on a real model (2026-12-15, CLI 2.1.347): the plan prompt alone, on sonnet at low effort, in a scratch repo with one `[ ]` row whose Branch cell is `—`. The planner returned `feature/p1-01-slugify-helper-article-titles`, switched to it, and its "docs: TODO P1-01 in progress" commit carried the name in the Branch cell and in `.build-loop/P1-01.json` ($0.21, 7 turns). The check is the opt-in "live:" test in `tests/build-loop-profiles.test.mjs` (`ALON_SKILLS_LIVE=1`); CI skips it.

Only the branch name is filled in. Every other eligibility rule is checked as before, and so is any approval a repo asks for in its own docs. A row whose text says it has no branch of its own (a review row that runs on other rows' pull requests) stays ineligible.

## Flow picker

Every row runs on one of two flows. The picker is a set of rules over the row's text. It makes no model call and adds no dependency.

| Flow | What runs | Profile |
|---|---|---|
| light | One build session per row (opus, medium) from the templated prompt. It runs only the affected tests (`affected-tests.mjs`, fallback scope included; the guard refuses a whole-suite run), and CI is the gate. One read-only review (opus, high) covers the whole batch at the end, followed by one fix stage (sonnet, medium) | mechanical. A row the classifier calls docs or fix keeps that profile |
| loop | The full pipeline: scout, spec, build, the refute lenses, fix rounds | engine |

### The label

A row carries its flow as a marker at the end of its Task cell, so the table keeps its five cells:

```text
| NTF-03 | End-to-end spec: an Instructor's and a Coordinator's counts ... (flow: light - test-only: "End-to-end spec" follows the existing test patterns) | [06 §6.2](...) | [ ] | — |
```

The syntax is `(flow: light)` or `(flow: loop)`, with an optional ` - <one-line reason>` before the closing bracket. The reason can't contain `(`, `)` or `|`. To flip a row, edit the word.

At phase planning, once a phase's rows are written, label them:

```text
node <plugin-root>/scripts/flow.mjs label --phase NTF            dry run: prints id, flow, reason and source (auto or label)
node <plugin-root>/scripts/flow.mjs label --phase NTF --write    adds a marker to each open row that has none
node <plugin-root>/scripts/flow.mjs label --rows NTF-03,NTF-04   those rows, whatever their status
```

`--write` adds markers and changes nothing else. A row that already has a marker is printed with the source `label` and left as it is. `--phase X` takes the rows under a heading `Phase X ...` or `X ...`, and the rows whose id starts with `X-` or `X.`. With neither flag it takes every row that isn't finished or merged. `--todo <file>` and `--repo <path>` point it somewhere else.

A label that is present always beats the rules and the usage-pressure rule. The planner is told to keep the marker and hand it back with the row, and the loop reads it there.

### The rules

A row with no label gets the rules' answer when it is built. The rules read the Task cell, the Architecture Ref cell and the row's tags. The first one that fires wins, and its name goes into the reason.

| Rule | Fires on | Flow |
|---|---|---|
| quality-first | a `quality-first` or `[quality]` tag anywhere in the row | loop |
| security/auth/permissions | the classifier's auth and security words (auth, OAuth, JWT, CSRF, login, session, cookie, token, secret, password, permission, role, crypto, CORS and the like) in the Task cell or the Architecture Ref; payment, billing, upload, webhook | loop |
| DB schema or migration | DDL words (create/alter/drop table, column, index, constraint, schema, a bare "table"), a migration with a schema word, a bare migration with no data-only qualifier | loop |
| API, CI or dependency change | endpoint, route, API, CI or workflow, a dependency or stack upgrade. These stay loop because a light build that meets them escalates anyway | loop |
| data-integrity risk | data integrity, data loss or repair, backfill, dedupe, purge, truncate, cascade, deleting rows or records, transaction, concurrency, race condition, idempotency, reconcile | loop |
| large cross-cutting change or new module | cross-cutting, new module/service/package, rewrite, rework, overhaul, redesign, restructure, refactor, "across the app", "all screens", or an Architecture Ref that names four or more docs | loop |
| vague acceptance criteria | improve, clean up, tidy, polish, TBD, "as needed", "where possible", etc, various, enhance, optimize, investigate, explore, better, or a TBD Architecture Ref, when the row names no test class, test file or endpoint | loop |
| test-only | the row starts with "End-to-end spec", "E2E test", "Unit tests" and the like, or says "tests only" | light |
| data-only migration, docs-only, small bug fix, small and follows a pattern | the classifier's light rows (below) | light |
| small and clear | nothing above fired | light |

The keyword tables exist once, in `workflows/build-loop.js` between the `>>> flow rules` and `<<< flow rules` lines. That file is a Workflow script and can't import or export, so `scripts/flow.mjs` evaluates the block and exports its functions (`pickFlow`, `parseFlowLabel`, `flowProfile`, `classifyRow`) for the driver and the tests.

One change from before: a row that matches nothing used to go to engine. It now goes to light. Row NTF-03 of the measured project ("End-to-end spec: an Instructor's and a Coordinator's counts and lists ...") is the example: the old classifier found no rule and picked engine, and the picker calls it light, a test-only row.

### Usage pressure

When the 5-hour window has room for a light session but not for a loop session, `autobuild.mjs` still starts a session, with one row and `usagePressure` set. In that session:

- A row with no label runs light, also when the rules say loop. The gate line and the row's `profileReason` both say so.
- A labeled row is never changed. A light label runs light. A loop label, or a row that is already on the loop (an engine profile in its state, an earlier escalation), is not started: the session ends with `usage pressure: loop row <id> not started ...` and the driver ends the run as the gate does, with exit code 3 and the `resume with:` line.
- A light build that asks for the engine (valve 1) is recorded and left for the next run. So is a light diff that needs the engine lenses (valve 2).

With `--task <id>` the driver reads the row's label before it starts anything: a light label is priced at the measured cost of `mechanical`, a loop label at that of `engine` (see [the usage-window rule](#the-usage-window-rule)).

### Auto-escalation

A light row moves to the loop by itself in two cases. In both the label is rewritten with the reason and the next run builds the row on engine.

| Trigger | Who calls it | Label afterwards |
|---|---|---|
| The batch review has a blocking finding for the row and the one fix stage leaves it open (not fixed, not reported, or the affected tests fail after it) | the loop's batch-notes close stage runs `flow.mjs escalate <id> --reason "blocking review finding" --base <base>` | `(flow: loop - escalated: blocking review finding)` |
| CI failed twice on the row's PR | the ship step runs `flow.mjs ci-fail <id>` after each red CI run | `(flow: loop - escalated: CI failed twice)` |

`flow.mjs escalate <id> --reason "<text>"` rewrites the marker. If the row is `[FINISHED - PENDING MERGE]` it also reopens it: the Status token becomes `[IN PROGRESS]` (the note behind it stays) and `.build-loop/<id>.json` is written with `escalated`, the same record valve 1 leaves. The next run's plan resumes the row from that file, picks engine, and starts at scout. The light commits stay on the branch, and the builder is told to keep what is there. The base commit is `--base`, else the parent of the row's `Build-Loop-Stage: <id> plan` commit, else the merge base with main. When there is no branch or no base, the Status cell goes back to `[ ]` and the row starts again.

`flow.mjs ci-fail <id>` counts in the row's own marker, so nothing extra is tracked: the first failure turns `(flow: light - <reason>)` into `(flow: light - <reason>; ci-fail 1)`, and the second escalates. On a row that is already loop it does nothing.

Neither command commits. The caller commits `TODO_WORKFLOW.md` (and `.build-loop/` when a state file was written) on the row's branch. This is the part of a ship prompt that reports a red CI run; paste it into the ship prompts of other repos:

```text
When CI on this PR is red:
1. On the PR's branch, run: node <plugin-root>/scripts/flow.mjs ci-fail <task id>
2. Commit what it changed (TODO_WORKFLOW.md, and .build-loop/ if it wrote a state file) as "docs: TODO <task id> CI failure recorded", and push.
3. If the output says "still light": fix the failure, push, and watch CI once more.
4. If the output says "flow loop (escalated: CI failed twice)": stop. Do not fix and do not merge. The row is back to [IN PROGRESS] with a loop label, and the next build-loop run rebuilds it on the engine profile. Say so and end the session.
```

## How a row gets its profile

In this order, first match wins:

1. An escalation: a light build that found risky work, or a label that says `escalated:`.
2. `rowProfiles` for that row, then `--profile <name>`. These are the run's own options and beat a label for that run.
3. Under `--profile auto` (the default): the row's flow label. light maps to mechanical, or to docs or fix when the classifier below says so. loop maps to engine.
4. The profile recorded in the row's state file (a resumed row).
5. Usage pressure: a row that got this far runs light.
6. The [flow picker's rules](#the-rules).

The classifier decides which light profile a light row gets, and its risk words feed the picker's loop rules:

| Row text | Profile |
|---|---|
| DDL or schema change (create/alter/drop table, add/drop/rename column, index, constraint, schema, or a bare "column" or "table"), auth/authn/authz, OAuth, JWT, CSRF, SSO/SAML, signup/register, login, session, cookie, token, secret, password, credential, permission/role/RBAC, crypto, security, CORS, payment, billing, upload, webhook, an endpoint/route/API contract, CI or workflow changes, a dependency or stack upgrade | engine (flow loop) |
| A migration described as data-only (seed, template, reference/lookup data, inserted or updated rows, fixtures), with no DDL or risk word and no schema word (alter, add, drop, create, rename, not null, nullable, unique, column, table). Example: "Flyway migration that inserts the X template" | mechanical |
| A bare "migration" with no data-only qualifier, or a migration row with any schema word | engine (flow loop) |
| Docs only (README, docs, wording, typo, comments) with no code words | docs |
| A bug fix, regression or failing test with no risk word | fix |
| Templates, forms, seed data, copy changes, config values, small UI text and the like, with no risk word | mechanical |
| Nothing matches | mechanical, unless one of the picker's other loop rules fires |

To see what auto would pick without building anything: `/alon-skills:build-loop {"dryRun":true,"classify":["<row text>", ...]}`. Each answer carries `flow`, `labeled`, `profile` and `why`.

## Overrides

| What | How |
|---|---|
| Profile for the whole run | `autobuild.mjs --profile mechanical`, or `"profile": "mechanical"` in `.claude/build-loop.json` (the flag beats the file) |
| Profile for one row | `"rowProfiles": {"P7-18": "docs"}` in the config file or the in-session args |
| A model for one profile's stage | `{"models": {"mechanical": {"build": "sonnet"}}}` |
| A model for an engine stage | `{"models": {"build": "sonnet"}}` (flat keys apply to engine only, except `plan`, which also sets the plan stage under auto) |
| Effort | `{"efforts": {...}}`, same two shapes |
| The plan stage under auto | `{"models": {"auto": {"plan": "opus"}}, "efforts": {"auto": {"plan": "medium"}}}` |
| The batch review, its fix stage, its note-writing close | `{"models": {"batch": {"review": "...", "fix": "...", "close": "..."}}}` |
| Skip the batch review | `{"batchReview": false}` |
| Don't push after each stage | `{"pushEachStage": false}` |

## Escalation valves

Two checks keep a misclassified row from shipping on a light profile:

1. The light build prompt tells the builder to read the files before editing. If the row actually needs DDL, auth or security code, a token, an endpoint or a CI change, it stops without editing and returns `escalate: true` with a reason. The loop keeps the plan and reruns the row as engine.
2. After every light build (fix rows included), measure inspects the diff. A migration file whose added lines hold DDL (CREATE/ALTER/DROP TABLE, ADD/DROP COLUMN, CREATE INDEX, CONSTRAINT, GRANT/REVOKE, CREATE ROLE/POLICY, TRUNCATE), or any path on a trust boundary (auth, security, token, session, crypto, permission, `.github/` and other CI files, dependency manifests and lockfiles), sends that row to the full engine review at once instead of the batch.

Both valves act inside a run and leave the row's label alone. The two escalations that rewrite the label (a blocking batch-review finding left open, CI failed twice) are under [Auto-escalation](#auto-escalation).

## Resume from the branch

The state lives on the pushed feature branch, so a fresh clone can carry on:

- Each stage that changes anything ends with a commit carrying the trailer `Build-Loop-Stage: <taskId> <stage>`. Read-only stages (scout, measure) record their answer in the state file and commit it.
- Per-row state is a tracked file, `.build-loop/<taskId>.json`: `{taskId, profile, baseCommit, branch, completedStages, artifacts}`. Small artifacts such as the spec sit beside it in `.build-loop/<taskId>/`.
- After each stage commit the loop runs `git push -u origin <branch>` when a remote named origin exists and `pushEachStage` is on. It never force-pushes. A failed push is logged and the run goes on.
- On resume, plan reads `.build-loop/<taskId>.json` (or, if it's missing, the `Build-Loop-Stage` trailers in `git log`) and continues at the first stage not recorded complete. Plan, spec and build are never redone once recorded.
- Close removes `.build-loop/<taskId>*` in its final commit, so the state never reaches main. The exceptions are an engine build that ends BLOCKED, and a row of any profile whose tests or verify skill failed (next section).

When `autobuild.mjs` stops on a usage limit, a cap or a crash, it prints a `resume with:` line. Running that command again resumes the row. The driver never resets or cleans the branch. If the cut stage left uncommitted edits, the planner stops on a dirty tree, so check `git status` first.

### Resuming a blocked row

When an engine build ends BLOCKED (a failing test command, a missing tool), the spec and part of the build are already on the branch. Close sets the row to `[BLOCKED] <reason>` and leaves `.build-loop/<taskId>.json` and its artifacts in place. The session's last line says so: `build blocked on <id>: ... (state kept on <branch>: clear the blocker, then run the loop with task <id> to resume at build)`.

Clear the blocker, then name the row: `autobuild.mjs --task <id>`, or `/alon-skills:build-loop <id>` in a session. The planner treats a `[BLOCKED]` row as resumable only when it is named this way, its branch exists locally or on origin, and its state file or `Build-Loop-Stage` trailers are readable. It sets the row back to `[IN PROGRESS]` in a plan commit and the run continues at the first stage not in `completedStages`, which for a blocked build is build. The builder is told that earlier commits and `build.md` may already be there. The close of that run removes the state as usual.

- The blocked attempt leaves two records on the branch: close's "docs: TODO <id> blocked" commit and its `docs/handoff.md` entry "<date> — <id> [BLOCKED] (<branch>)". After a resume both are out of date, and on the NTF-01 rerun two lenses blocked on them ("docs and code disagree", "extra TODO commits"). The planner's "in progress again" commit now appends `, superseded: resumed <date>` to that entry's heading and leaves its bullets as history. The lens prompts say that the plan and close commits of the row's earlier attempt, which carry a `Build-Loop-Stage: <id> plan` or `close` trailer, are expected, and that a superseded entry isn't compared with the code. A TODO or handoff edit in a commit without one of those trailers still blocks.
- A build whose tests failed is never closed as finished, on any profile. The build reports `failingTests` (and `testsPassed` false). Unless a later stage ran the tests and saw them pass (a fix stage with `testsPassed`, or a correctness lens that ran tests and passed), the loop turns the finished outcome into `[BLOCKED] tests failed: <tests>` and keeps the state. That decision is in the loop's code. The close prompt also says not to write "passes" or "passes locally" for a failing test. A resume of such a row builds again, so the tests run again. On NTF-03 (2026-12-15) the close wrote "passes locally" although the lifecycle test had failed.
- A run that names no task never picks up a `[BLOCKED]` row.
- A `[BLOCKED]` row that waits on a pending decision (eligibility rule 4) is resumed only when you name it. Naming it is your go-ahead.
- A row blocked by a loop from before this change has no state file left. The planner restores it from the parent of the close commit that removed it.
- A light build that blocks has nothing past plan to resume, so its close still removes the state. Naming the row still resumes it: the planner restores the state that close removed, and the row builds again.

## Batch review and one fixer

Mechanical rows get no per-row review. After the last row of the run, one read-only review (opus, high) reads every mechanical row's diff, and one fix stage (sonnet, medium) fixes the blocking findings across those branches, running each row's affected tests. Findings that are still open after the fix stage aren't dropped: one close-type stage appends `Left for batch-review: ...` to each affected row in TODO_WORKFLOW.md, and the run's result lists them under `batch.leftForBatchReview`. The same stage escalates each of those rows to the loop flow (see [Auto-escalation](#auto-escalation)), and the result lists them under `batch.escalated`.

`autobuild.mjs --batch <n>` lets one `claude -p` session take up to n rows when the profile is light or auto, so those rows share one batch review. An engine row is still built alone: if the classifier finds one after another row, the session stops and leaves it for the next session, which resumes it from its committed plan. The same holds for a light row whose build escalates after another row: an `escalate` stage (haiku, low) records the escalation in the row's state file and the session stops, so the next session resumes the row on engine. The default is `--batch 1`, one row per session.

## The same flow without build-loop

This is the flow measured under [Why](#why), run by hand:

1. Per task, write the prompt with prompt-generator's light mode, then run one session: `claude -p --model opus --effort medium "<the light prompt>"`. The session runs affected tests only, opens a PR and stops. CI is the gate.
2. After the batch, run one review-only session: `claude -p --model opus --effort high` with a prompt that, for each PR, checks it out (`gh pr checkout <N>`), runs `/pr-review-toolkit:review-pr` and reports the findings without editing anything.
3. Run one fixer session (sonnet or opus, medium effort) over the findings from step 2, across the batch's branches.
4. Once CI is green on a PR, merge it with `gh pr merge <N> --merge`. Merge commits only, never squash or rebase.

Where the pieces live:

| Piece | Where |
|---|---|
| prompt-generator (light mode) | `skills/prompt-generator` in this repo, loaded as the `alon-skills` plugin |
| pr-review-toolkit | the official plugin from the `claude-plugins-official` marketplace (`claude plugin install pr-review-toolkit@claude-plugins-official`); not part of this repo and not edited here |
| affected-tests | `scripts/affected-tests.mjs` in this repo |

## The usage-window rule

A session may take the 5-hour window all the way to 100%. A session must never start if its cost would hit the limit before it finishes. The cost is measured, not guessed: a session starts only if current% + measured% <= 100.

`autobuild.mjs` reads the measured % from a run log. Give it the log and a command that prints the window:

```text
node <plugin-root>/scripts/autobuild.mjs --task NTF-01 --usage-cmd "python3 /path/to/usage-check.py" --usage-log /path/to/task-log.tsv
AUTOBUILD_USAGE_CMD="node /path/to/harness/src/usage.ts probe" AUTOBUILD_USAGE_LOG=/path/to/task-log.tsv node <plugin-root>/scripts/autobuild.mjs --tasks 3
```

The usage command is yours: any script that prints a line like `5-hour window: 36% used, resets 15:40 Asia/Jerusalem (Tue 15 Dec), in 2h01m` (the harness line `window 36%, resets ..., weekly ...` reads too). Only the output is read, not the exit code. Each flag beats its environment variable.

### The run log

One run per line, tab separated: name, start, duration, `5h:<before>%-><after>%`, `cost_usd:<n>`, `exit:<code>`, `mode:<m>`, then profile, model, effort, ci_first_try, review_blockers. Rows written before 2026-12-15 have only the first seven columns. A run's delta is after minus before. A run counts for a profile when its profile column starts with `engine`, `mechanical`, `fix` or `docs` (`engine(auto)`, `mechanical(light, label)`), and for the batch review when its mode is `batch-review`. These rows are ignored: no profile (`setup`, `prestep`, `resume(engine)`, the seven-column rows), no reading (`->?`), a killed run (`exit:killed`, 137 or 143), and a delta across a window reset (after below before). The log is read again before each session.

| What the log holds for the session's profile | The cost the gate uses |
|---|---|
| one or more measured runs | the median of their deltas |
| no measured run, but runs of other profiles | the largest single delta of any profile, never a guess |
| no measured run at all, or no log | none: the session starts while the window is under 100%, and the gate line says no measurement exists |

The gate line names the value and its source, for example `a session of profile engine is measured at 16% (the median of 3 measured engine runs) (40 + 16 <= 100)`. The build loop's ledger (`.claude/scratch/build-loop/runs/*.jsonl`) holds no window readings (checked 2026-12-15), so the gate does not read it.

| Reading | What autobuild does |
|---|---|
| used% + measured% <= 100 | prints the gate line and starts the session |
| used% + measured% > 100 | starts nothing: `stopped: usage gate: ... it resets <time>; session <n> not started`, a `resume with:` line, exit code 3, and the ledger's run-end outcome `gate:usage` |
| no reading in the output (the command failed) | one warning line, and the session starts |
| no command at all | one warning line at the start of the run; nothing else changes |

The profile is the session's: `rowProfiles` for a `--task` row, else `--profile`, else the config's `profile`. Auto, none and anything unknown count as engine. A light `--batch` session counts its rows at the profile's cost plus one batch review. A dry run is not gated.

With no profile named, the [flow picker](#usage-pressure) adds two things. A `--task` row's flow label sets the price: light as mechanical, loop as engine. And when engine doesn't fit but a light session does, the session starts under usage pressure with one row instead of stopping: a row with no label runs light, and a loop row is not started. With no measurement there is no pressure: both prices are unknown.

History: until 2026-12-15 the gate used fixed priors in percent of the window: mechanical 5, fix 5, docs 2, batch review 29 (one measurement, 2026-12-14), engine 25 (the top of a measured 18 to 25). They are gone from the code.

## affected-tests.mjs

```text
node <plugin-root>/scripts/affected-tests.mjs --base <ref>     changed files = git diff <ref>...HEAD plus uncommitted and untracked
node <plugin-root>/scripts/affected-tests.mjs --files a,b       changed files = those paths
  --repo <path>   the repo (default: cwd)
  --json          {scope, commands, tests, reason}
```

| Exit | Meaning | What to run |
|---|---|---|
| 0 | scope `narrow`: every changed file maps to a test | each printed command, nothing else |
| 0 | scope `fallback`: some changed file maps to none (a class whose tests are not named after it, a build/config/CI file, a deleted or unknown file). The reason is on stderr | each printed command, nothing else: the tests that did map plus the tests beside each unmapped source |
| 3 | scope `ci`: no test maps to the change and none sits beside it | no tests; lint only, and say so. CI covers it |
| 4 | nothing testable changed (docs only, or no changes) | nothing |
| 2 | bad arguments | fix the call |

It maps Gradle and Maven sources to their `*Test`/`*Tests`/`*IT`/`*IntegrationTest` classes. A class with no test of its own name is covered by a test class that the same change set creates or changes in its package or one under it, so a new class with a new test named after the feature (`WaitingController.java` with `WaitingTests.java`) gives `./mvnw -q test -Dtest=WaitingTests` on its own. It maps vitest and jest files to their test files, `node --test` scripts to `tests/<name>.test.mjs`, and pytest modules to `test_<name>.py` (the pairing rule is JVM only). A Playwright spec maps to itself under the repo's Playwright command: `cd frontend && npm run test:e2e -- e2e/x.spec.ts` when the package has a script that runs `playwright test` (`test:e2e` first), else `npx playwright test e2e/x.spec.ts`. Playwright owns a file under the `testDir` of a `playwright.config.*` in its dir or one above it within its package, or under an `e2e/` dir when the config names no `testDir`. A changed helper there maps to the specs that import it. Vitest and jest never get those files. A Flyway migration `V<version>__<description>.sql` selects test classes named `*Migration*` or `*Flyway*`, tests that mention `V<version>`, and tests that mention the description's distinctive words. A generic word such as "Template" isn't enough on its own.

The fallback, for a source with no test mapped to it: a JVM class gets the test classes directly in its own package under the module's `src/test` (not the sub-packages); a JS, TS or Python file gets the test files in its own dir, in a `tests/`, `test/` or `__tests__/` dir right under it, or in a test dir that mirrors it (`src/billing/x.ts` → `tests/billing/*`). A flat `tests/` dir is the whole suite, so it never counts. A file with no test nearby is named in the reason as left to CI. No answer means "run the full suite".

It never runs the tests and never touches the network.

## Cost per stage

A Workflow session reports one cost for all its stages, and neither the Workflow journal nor the agent transcripts hold a cost per stage (checked 2026-12-15). `ledger.mjs report` therefore estimates it: each session's reported cost is split over its stages by their share of the tokens (input, output, cache read and cache write, counted alike). The Stages table shows it as `cost est`, and `report --json` as `usdEst` with `estimated`, the number of stages that have one.

It is an estimate, not a bill. It ignores that models and token kinds are priced differently, so a fable stage reads too cheap and a haiku stage too dear, and it spreads the launching session's own share over the stages. A stage with no readable transcript gets none. A driver that runs each stage as its own process (the harness) reports a real cost per stage: that stays in the `cost` column and gets no estimate. The estimate is computed when the ledger is read, so older ledgers show it too.

For NTF-01 ($7.06 for the session): spec about $3.91, build $2.54, close $0.22, scout $0.21, plan $0.18.

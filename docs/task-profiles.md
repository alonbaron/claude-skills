# Task profiles

Not every TODO row needs the full build loop. A row that adds a form template doesn't need a spec session, a panel of review lenses and repeated full test runs. This page covers the four profiles the build loop uses, how a row gets one, how a cut run picks up again from the branch, and how to run the same flow by hand without the build loop.

The harness side (the usage-window gate and the auto-resume watchdog) is documented in [harness/docs/task-profiles.md](https://github.com/alonbaron/harness/blob/main/docs/task-profiles.md).

## Why

Measured on ClinTrack (Spring Boot + React), 14 Dec 2026:

- A light build (Opus at medium effort, one session per task, affected tests only, CI as the gate), run by hand on 6 PRs (#131-#136), took about 5.8% of the 5-hour usage window, $5.0 and 13 minutes per PR for the build alone. #131-#134 passed CI on the first try. #135 failed once because a test class was missing from the local test list, and was fixed 4 minutes later. #136 passed.
- The old full flow (Opus at high effort, a prompt-writing session, the build, a 6-aspect review, a fixer, the full suites run repeatedly) took 21.7%, $20.2 and 45 minutes per PR over 10 PRs.
- Counting the shared batch review (29% of the window, $16.30) and the fixer (12%, $4.82), the light flow comes to about 12.7% and $8.5 per PR.
- The comparison isn't like-for-like: the light rows were template migrations, the full-flow rows engine features. And these numbers come from the hand-run flow: the profile code on this page has no real logged run yet.
- Sessions that stopped on the usage limit sat idle for hours until someone restarted them by hand. Resuming from the branch, plus the harness watchdog, is the fix for that.

## The four profiles

| Profile | Stages (model, effort) | Local tests | Review | Docs written at close |
|---|---|---|---|---|
| engine | plan (fable, high), scout (haiku, low), spec (fable, high), research (sonnet, medium), build (opus, medium), measure (haiku, low), refute lenses (sonnet medium; invariants and critic opus high), arbiter (fable, high), fix (opus, high), close (sonnet, low) | the full verification commands | all refute lenses, up to `maxFixRounds` fix rounds | TODO note, handoff entry, reusable patterns |
| mechanical | plan (sonnet, low), build (opus, medium) from a templated prompt, measure (haiku, low), close (haiku, low) | affected only | none per row; one batch review at the end of the run (opus, high, read-only), then one fix stage (sonnet, medium) | one-line TODO note |
| docs | plan (sonnet, low), build (sonnet, low), measure (haiku, low), close (haiku, low) | none | none | one-line TODO note |
| fix | plan (sonnet, low), build (sonnet, medium: failing test first, then the fix, then affected tests), measure (haiku, low), one reviewer (sonnet, medium), close (haiku, low) | affected only | the one reviewer; one fix stage if it blocks | one-line TODO note |

Engine is the pipeline the loop had before profiles, except that its build stage now runs on opus instead of sonnet. The mechanical build prompt is filled from the TODO row text, the doc sections the row names, the repo's Commands table and the affected-tests command. There is no spec stage and no separate prompt-writing session.

Under `profile: auto` the plan stage itself runs on sonnet at low effort, because the row's profile isn't known until plan returns and picking a row is mechanical work. An explicit `--profile engine` plans on fable at high effort, as before. This is a deliberate cost saving: under auto, engine rows are planned on sonnet too. A flat plan override (`{"models": {"plan": "opus"}}`, `{"efforts": {"plan": "high"}}`, for example from an existing `.claude/build-loop.json`) still applies to the auto plan stage; a nested `auto` key beats it.

## How a row gets its profile

An explicit choice always wins: `rowProfiles` for that row, then `--profile <name>`. Otherwise (`--profile auto`, the default) the loop classifies the row's Task cell:

| Row text | Profile |
|---|---|
| DDL or schema change (create/alter/drop table, add/drop/rename column, index, constraint, schema, or a bare "column" or "table"), auth/authn/authz, OAuth, JWT, CSRF, SSO/SAML, signup/register, login, session, cookie, token, secret, password, credential, permission/role/RBAC, crypto, security, CORS, payment, billing, upload, webhook, an endpoint/route/API contract, CI or workflow changes, a dependency or stack upgrade | engine |
| A migration described as data-only (seed, template, reference/lookup data, inserted or updated rows, fixtures), with no DDL or risk word and no schema word (alter, add, drop, create, rename, not null, nullable, unique, column, table). Example: "Flyway migration that inserts the X template" | mechanical |
| A bare "migration" with no data-only qualifier, or a migration row with any schema word | engine |
| Docs only (README, docs, wording, typo, comments) with no code words | docs |
| A bug fix, regression or failing test with no risk word | fix |
| Templates, forms, seed data, copy changes, config values, small UI text and the like, with no risk word | mechanical |
| Nothing matches | engine |

To see what auto would pick without building anything: `/alon-skills:build-loop {"dryRun":true,"classify":["<row text>", ...]}`.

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

## Resume from the branch

The state lives on the pushed feature branch, so a fresh clone can carry on:

- Each stage that changes anything ends with a commit carrying the trailer `Build-Loop-Stage: <taskId> <stage>`. Read-only stages (scout, measure) record their answer in the state file and commit it.
- Per-row state is a tracked file, `.build-loop/<taskId>.json`: `{taskId, profile, baseCommit, branch, completedStages, artifacts}`. Small artifacts such as the spec sit beside it in `.build-loop/<taskId>/`.
- After each stage commit the loop runs `git push -u origin <branch>` when a remote named origin exists and `pushEachStage` is on. It never force-pushes. A failed push is logged and the run goes on.
- On resume, plan reads `.build-loop/<taskId>.json` (or, if it's missing, the `Build-Loop-Stage` trailers in `git log`) and continues at the first stage not recorded complete. Plan, spec and build are never redone once recorded.
- Close removes `.build-loop/<taskId>*` in its final commit, so the state never reaches main.

When `autobuild.mjs` stops on a usage limit, a cap or a crash, it prints a `resume with:` line. Running that command again resumes the row. The driver never resets or cleans the branch. If the cut stage left uncommitted edits, the planner stops on a dirty tree, so check `git status` first.

## Batch review and one fixer

Mechanical rows get no per-row review. After the last row of the run, one read-only review (opus, high) reads every mechanical row's diff, and one fix stage (sonnet, medium) fixes the blocking findings across those branches, running each row's affected tests. Findings that are still open after the fix stage aren't dropped: one close-type stage appends `Left for batch-review: ...` to each affected row in TODO_WORKFLOW.md, and the run's result lists them under `batch.leftForBatchReview`.

`autobuild.mjs --batch <n>` lets one `claude -p` session take up to n rows when the profile is light or auto, so those rows share one batch review. An engine row is still built alone: if the classifier finds one after another row, the session stops and leaves it for the next session, which resumes it from its committed plan. The same holds for a light row whose build escalates after another row: an `escalate` stage (haiku, low) records the escalation in the row's state file and the session stops, so the next session resumes the row on engine. The default is `--batch 1`, one row per session.

## The same flow without build-loop

This is the ClinTrack flow, run by hand:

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

A session may take the 5-hour window all the way to 100%. A session must never start if its estimated cost would hit the limit before it finishes.

| Session | Prior estimate (% of the window) |
|---|---|
| mechanical | 5 |
| fix | 5 |
| docs | 2 |
| batch review | 29 (a single measurement, 2026-12-14) |
| engine | 25 (the top of the measured 18-25) |

Once at least one real run of a profile has been logged, the median of the logged costs replaces its prior. A session starts only if current% + estimate <= 100. The harness repo implements the gate in `src/usage.ts` and the auto-resume watchdog in `src/watch.ts`.

## affected-tests.mjs

```text
node <plugin-root>/scripts/affected-tests.mjs --base <ref>     changed files = git diff <ref>...HEAD plus uncommitted and untracked
node <plugin-root>/scripts/affected-tests.mjs --files a,b       changed files = those paths
  --repo <path>   the repo (default: cwd)
  --json          {scope, commands, tests, reason}
```

| Exit | Meaning | What to run |
|---|---|---|
| 0 | narrow scope found | each printed command |
| 3 | no narrow scope (a source file with no test, a build/config/CI file, an unknown file) | the repo's full test command, once |
| 4 | nothing testable changed (docs only, or no changes) | nothing |
| 2 | bad arguments | fix the call |

It maps Gradle and Maven sources to their `*Test`/`*Tests`/`*IT`/`*IntegrationTest` classes, vitest and jest files to their test files, `node --test` scripts to `tests/<name>.test.mjs`, and pytest modules to `test_<name>.py`. A Flyway migration `V<version>__<description>.sql` selects test classes named `*Migration*` or `*Flyway*`, tests that mention `V<version>`, and tests that mention the description's distinctive words. A generic word such as "Template" isn't enough on its own. It never runs the tests and never touches the network.

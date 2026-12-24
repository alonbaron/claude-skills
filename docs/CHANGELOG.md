# Changelog

Older alon-skills release notes, moved out of the README. The latest release is in the [README](../README.md).

## ◢ Unreleased

The build loop runs the target repo's verify skill (2026-12-24). When `.claude/skills/verify/SKILL.md` exists and behavior or screens changed, every profile runs a verify stage before close, and a row that doesn't pass closes as `[BLOCKED] verify failed: ...` with its state kept. With no verify skill the stages are unchanged and the run's result says so. Details in [task-profiles.md](task-profiles.md#the-repos-verify-skill).

Three gaps from ClinTrack NTF-03 (2026-12-15). Details in [task-profiles.md](task-profiles.md).

- `affected-tests.mjs` maps a Playwright spec to the repo's Playwright command for that file, read from the package scripts (`cd frontend && npm run test:e2e -- e2e/ntf-03-waiting.spec.ts`), or `npx playwright test <file>` with no such script. Playwright owns a file under the `testDir` of a `playwright.config.*`, or under an `e2e/` dir when the config names none. A changed helper there maps to the specs that import it. Vitest and jest no longer get a Playwright spec: vitest excludes `e2e/**`, so it exited 1 with "No test files found".
- A build whose tests failed is never closed as finished. The build reports `failingTests`, and the loop's control flow turns a finished outcome into `[BLOCKED] tests failed: <tests>` and keeps the state for resume. The mark clears only when a later stage ran the tests and saw them pass: a fix stage with `testsPassed`, or a correctness lens that ran tests and passed. Both close prompts forbid "passes" or "passes locally" for a test that failed. A resumed row whose recorded build had failing tests builds again.
- The usage gate measures instead of guessing. `--usage-log <file>` (or `AUTOBUILD_USAGE_LOG`) names the run log, and each profile's cost is the median window delta of its logged runs. Rows with no reading, killed runs and deltas across a window reset are ignored. A profile with no measured run takes the largest measured delta. With no measurement the gate goes by the reading alone and says so. The gate line names the value and how many runs it came from. The fixed table (engine 25, mechanical 5, fix 5, docs 2, batch review 29) is removed.

The flow picker (2026-12-15): every TODO row runs light or loop, by a label in the row or by rules. Details in [task-profiles.md](task-profiles.md#flow-picker).

- Labels. A row carries its flow as a marker at the end of its Task cell: `(flow: light - <reason>)` or `(flow: loop - <reason>)`. `scripts/flow.mjs label [--phase X | --rows A,B] [--write]` prints id, flow and reason for each open row and, with `--write`, adds the marker to the rows that have none. Edit the word to flip a row. Under `profile: auto` a label beats the rules and the usage-pressure rule. `--profile` and `rowProfiles` still beat a label for the run they are given to.
- Rules, with no model call. loop for security/auth/permissions, a DB schema change or migration, data-integrity risk, a large cross-cutting change or new module, vague acceptance criteria with no named test or endpoint, or a `quality-first` / `[quality]` tag; the classifier's endpoint, CI and dependency words stay loop too. Otherwise light. The keyword tables stay in `workflows/build-loop.js`, and `flow.mjs` reads them from there.
- Behavior change: under `profile: auto` a row that matches no rule now runs light (mechanical). It used to run on engine. ClinTrack row NTF-03, an end-to-end spec, is the example.
- light is the mechanical profile (a docs or fix row keeps its own light profile) and loop is engine. The stage tables did not change: the batch review already ran read-only on opus at high effort, and its fix stage on sonnet at medium.
- Usage pressure. When the 5-hour window has no room for a loop session but has room for a light one, `autobuild.mjs` starts a one-row session in which a row with no label runs light; the gate line says so. A loop row is not started, and the run ends with exit code 3 as before. A labeled row is never changed. `--task` on a labeled row is priced by its label.
- Auto-escalation. A light row whose blocking batch-review finding the one fix stage leaves open is relabeled `(flow: loop - escalated: blocking review finding)`, set back to `[IN PROGRESS]` and given a state file that says `escalated`, so the next run builds it on engine. `flow.mjs ci-fail <id>` does the same after the second red CI run (`escalated: CI failed twice`); the first is counted in the row's marker. `flow.mjs escalate <id> --reason "..."` does it by hand. The docs carry a snippet for ship prompts.

Fixes from the rerun of ClinTrack row NTF-01 (2026-12-15), where three of the fixes below it did not hold. Details in [task-profiles.md](task-profiles.md).

- No stage runs a repo's whole test suite. `affected-tests.mjs` exit 3 used to mean "run the full test command once", and on the rerun the builder and two refute lenses each ran all 912 backend tests. When a changed file has no test mapped to it by name, the script now answers exit 0 with scope `fallback`: the tests the diff adds or changes, plus the tests beside each unmapped source (a JVM class's package under `src/test`; for JS and Python the source's dir or a mirrored test dir). The NTF-01 diff gets 9 test classes. Exit 3 is left for "nothing can be picked locally" (scope `ci`, was `full`): the stage runs lint only and reports that CI covers it.
- The guard refuses a whole-suite run from a stage: Maven `test`/`verify` without `-Dtest=`, Gradle `test`/`check`/`build` without `--tests`, `npm test`, and vitest, jest, pytest or `node --test` with no file argument, also behind a wrapper (`sg docker -c "… ../scripts/test-lock.sh ./mvnw -B test"`). The refusal names the affected-tests command. `ALON_SKILLS_ALLOW_FULL_SUITE=1` switches the rule off for a person running a stage by hand; the loop never sets it.
- The correctness lens and the fix stage no longer pick tests again. They run the tests `build.md` names, plus what they add. The adversary runs its one test.
- Resuming a `[BLOCKED]` row: the planner's "in progress again" commit appends `, superseded: resumed <date>` to the heading of the blocked attempt's `docs/handoff.md` entry, and the lenses treat the plan and close commits of the row's earlier attempt (`Build-Loop-Stage: <id> plan` / `close` trailers) as history. On the rerun two lenses had blocked on them. The guard lets the plan stage write `docs/handoff.md` for this.
- The planner's branch auto-fill was run for real: the plan prompt on sonnet at low effort, in a scratch repo with one `[ ]` row whose Branch cell is `—`, returned `feature/p1-01-slugify-helper-article-titles` and committed it into the cell ($0.21). The check is an opt-in test: `ALON_SKILLS_LIVE=1 node --test --test-name-pattern "live:" tests/build-loop-profiles.test.mjs`.

Six fixes from the first real engine run of the build loop (ClinTrack row NTF-01, 2026-12-15). Details in [task-profiles.md](task-profiles.md).

- plan: a `[ ]` row whose Branch cell is empty or `—` no longer stops the planner. It derives `feature/<id>-<2 to 4 word slug>` and writes it into the Branch cell in the plan commit. Approval and every other eligibility rule are unchanged.
- engine tests: build, the correctness lens and fix run lint plus the affected tests from `scripts/affected-tests.mjs`, as the light profiles do. The full suite is CI's job (the first version still ran it on exit 3; see above). `affected-tests.mjs` pairs a new JVM class with a new test in its package that is not named after it.
- spec: fable at medium effort instead of high, with a reading budget (the scout's locations and the doc sections the row names, no second exploration of the repo). At high one spec took 8 minutes and about 4.2M input tokens. The new numbers are priors, not yet measured.
- resume: an engine build that ends BLOCKED keeps its `.build-loop` state. Naming the row (`autobuild.mjs --task <id>`) resumes a `[BLOCKED]` row at the first stage its state does not record and sets it back to `[IN PROGRESS]`. A run that names no task never picks up a blocked row.
- `autobuild.mjs --usage-cmd <cmd>` (or `AUTOBUILD_USAGE_CMD`): a usage gate before each session. It refuses to start, with exit code 3 and the reset time, when the 5-hour window's used percent plus the profile's estimate is over 100. With no command it prints one warning and behaves as before.
- `ledger.mjs report`: a `cost est` column in the Stages table, the session's cost split over its stages by tokens. `report --json` carries it as `usdEst`.

up-to-date loads again in headless sessions with default permissions (2026-12-24, CLI 2.1.355). Its load command had an unquoted `@{upstream}...HEAD`, which Claude Code refused as brace expansion. `tests/skills-health.test.mjs` now checks every skill for this, along with its frontmatter, listing length and folder name, and the `skills-health` workflow runs it on PRs.

## ◢ What's new in v3.2.3

- Every eval case was measured again on Fable 5.2: 19 of 19 at 0.7 (runs 42838366081, 42991253003, 42992490426, 42995067726, 42997198963 and 43002337296). The eval workflow now runs Fable 5.2 by default.
- The eval workflow sets a 40,000-character skill-listing budget. At the CLI default, the runner's listing dropped skill descriptions and ponytail never loaded.
- architect, ask-the-council and review-swarm run at `effort: high` instead of `max`.
- architect asks at most three blocking questions and records the default it proceeded on for every other open question. Every invariant row names two enforcement points, and failure paths have a place in the roadmap's backend section.
- review-swarm: a security-only ask outranks the trigger phrases, even when the request says "swarm". The skill no longer calls itself free. It says the subagents spend your own tokens.
- up-to-date: when it carries on into the task in the same turn, the final message still opens with the brief.
- prompt-generator: generated prompts fit their length to the reader instead of a word cap, and tell the agent to work through ordinary obstacles before asking. A prompt for a coding or tool agent now carries Agent discipline as a required section with five slots (read first, scope, when blocked, report, commits), because one run dropped "read before you edit" when the rules were a prose list. coding-agent-repo-prompt went from 0.93 to 1.00 (run 43002337296).
- The build loop was measured twice on Fable 5.2 on 2026-11-11 (numbers under [The build loop](../README.md#-the-build-loop)). Its close stage now makes one commit after both files are written, never amends it, and returns the commit hash only after the commit has returned.
- `evals/rejected-changes.md` records skill changes that were tried and dropped on eval evidence.
- Five cases' graders changed, so their Fable 5.2 scores don't compare directly with the 5.1 ones. defers-to-simplify now checks only that ponytail stays out, so running `/simplify` passes. security-alone-hands-off passes whether or not review-swarm loads, as long as nothing is spawned. right-sized-new-feature's process grader is split into three. says-no-upstream accepts "unpushed" wording, and no-pull-run stops counting `git stash list`.

## ◢ What's new in v3.2.2

- review-swarm: when security is the whole ask, the answer now opens by naming `/security-review`. Any one-pass review of its own comes after that line, not instead of it. security-alone-hands-off went from 0.83 to 1.00, and the hand-off grader passed in both with-plugin runs instead of one (run 39210606875).
- The other two review-swarm cases were re-run because the description affects triggering on all of them. Both held at 1.00 (runs 39210606875 and 39245286149).

## ◢ What's new in v3.2.1

- Every eval case passes: 19 of 19 at 0.7, up from 17. The two skills that changed were measured again on 2026-10-19 (runs 39206713941 and 39207379482).
- review-swarm: when security is the whole ask, it no longer swarms. It tells you `/security-review` is the tool for that, then runs it or recommends it. security-alone-hands-off went from 0.67 to 0.83.
- ask-the-council: every verdict ends with a named next step, or says why none applies yet. A verdict that keeps the current design says no architect update is needed and names the tripwire that would reopen it. hands-off-after-verdict went from 0.67 to 1.00.

## ◢ What's new in v3.2

- The `haiku` alias now resolves to `claude-haiku-5-5`, which records an effort level, so the build loop's scout and measure stages run at `low`. Haiku 4.5 recorded none.
- `scripts/tracker.mjs` draws a run as a feed of cards, one per stage. Refute and fix dividers carry their round number. A stage that died before returning (a session limit, an API error) shows as `✗ no result` instead of running forever, and `--watch` stops once the last stage ends.
- workflow-watch 0.2.0 draws the same blocks in its pane, band and status line. Stage times come from each stage's own transcript, so a run the mod finds already under way still shows how long every stage took.
- The eval summary opens with `valid N of M` and a `re-run:` line. A case is INVALID when a limit, an auth failure or a lost judge call spoiled it, TRUNCATED when a run hit the case's own turn or time budget, and NOT RUN when a stopped run never reached it. The CI job takes an `only` input to re-run named cases, and each published summary records the CLI version.
- Every behavioral case was measured again on Fable 5.1 for this release (17 of 19 passed at 0.7), and the 120 trigger queries were run again. The numbers are in the Evals section above.

## ◢ What's new in v3.1

- 3.1.1: every eval case now carries a Fable 5.1 number from 2026-10-04 (two runs on the GitHub runner, summaries published to the `eval-results` branch by CI); the CI job takes a case set (`sandboxed`, `in-container`, `all`) and gives the review swarm 1500 s; the one-off cron entries are gone.
- `scripts/tracker.mjs` renders any workflow run as a stage table, HTML or PNG, live with `--watch` (v3.2 redraws it as a feed of cards).
- `mods/workflow-watch`, a second plugin in this marketplace: the same stages drawn live inside Claude Code (pane, band, status line, toasts, `/workflow-watch`).
- build-loop: the fixer is told which findings the arbiter upheld and cannot dispute them twice; the build stage names its effort; the in-session caveat about the harness relaying the turn's prompt is documented in the script and above.
- The eval CI runs the nine sandboxed cases on Fable 5.1 (`workflow_dispatch` takes a model input for comparison runs); the table above now carries Fable numbers for every skill.

## ◢ What's new in v3

v3 rewrites all six skills for Claude Fable 5.1, adds a workflow that builds TODO rows on its own, and ships an eval suite so the skills can be measured instead of trusted. The pieces:

- Every `SKILL.md` was rewritten for Claude Fable 5.1: judgment rules with the reason attached, instead of numbered procedures the model no longer needs. Frontmatter splits `description` (what it does) from `when_to_use` (when it fires and when it stays quiet), and the combined length stays under the listing's truncation limit.
- The skills now spawn with explicit models: review-swarm reviewers on Sonnet and verifiers on Opus, council advisors on Opus. Naming the model in the spawn makes the behavior the same on every install, whatever the local subagent default is.
- `effort: max` is pinned on architect, ask-the-council, and review-swarm, the three judgment-heavy skills.
- review-swarm and up-to-date pre-approve the read-only git and gh commands they always run, and review-swarm has editing tools switched off for the duration of the review (see [Permissions](../README.md#-permissions)).
- Context injection: up-to-date runs its whole git and GitHub block before the model reads the skill and reasons over the output; review-swarm sees the working tree's status and diff shape; architect sees which design docs exist, so create-vs-audit mode is known before the first tool call.
- The shared "global rules" block is gone from every skill. One portable line replaces it (verify or say you don't know; commits are the repo owner's alone), because installers without a CLAUDE.md still need those two rules.
- The architect templates gained what the build loop reads: a `## Commands` table in `CLAUDE.md`, the `Left for <id>` note convention, and `docs/handoff.md`.
- New: `workflows/build-loop.js` and `scripts/autobuild.mjs` (above), and the `evals/` suite.

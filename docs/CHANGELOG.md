# Changelog

alon-skills release notes. The [README](../README.md) has the short version of the latest release; its details and every older release are here.

## ◢ What's new in v3.5

Everything merged after v3.4.0, PRs #63 to #69, and the release PR itself (#70), newest first.

The README diagrams are redrawn in a dark monospace style with a matching light version (`assets/hero-light.svg` and `assets/build-loop-light.svg`), and the README picks one by GitHub's color theme. `assets/hero.svg` lists all seven skills with one selected eval case each, and `assets/build-loop.svg` shows the review rounds, the verify stage and the path from a repeated failure through `/improve` to the next run. #65 had added the verify stage to the old diagram, and #66 had fixed text that ran out of its boxes. The README's table of selected cases gains prompt-generator and improve.

The weekly run (#68 and #69, 2026-12-25).

- `scripts/improve-weekly.mjs` starts one improve run every 7 days from a `SessionStart` hook, on a Linux machine with no cron. It is capped at $5 for the session, $20 for evals and 4 hours, and starts only with the 5-hour usage window under 50% and the week under 70%. The attempt is recorded before the run starts, so a run that fails isn't paid for twice. `~/.claude/improve.paused` pauses it, `stop` ends a run and `status` shows the last result.
- The `improve-heartbeat` workflow takes one result code from that run, and nothing else. It goes red for `failed`, `timeout`, `interrupted`, `no-ledger` and `report`, and when no code came for 14 days. The collector doesn't count its red runs as a CI failure to fix.
- By 2026-12-25 one run had been started by hand. It ended with `none` at no cost, because every repeated problem had already been judged.

`improve.mjs collect` shows what still blocked a row whose refute stage kept failing (#67, 2026-12-25): the lens, the file and line, and a short summary, for at most four findings. Quoted text, links, addresses, login tokens, absolute paths and diffs are masked, and the publish check knows the full text. `tests/improve-refute-findings.test.mjs` covers it, but the `improve` workflow doesn't run that file yet.

The improve skill (#63 and #64, 2026-12-24). The design is in [improve-design.md](improve-design.md); its last step, pruning, is not built.

- `scripts/improve.mjs collect` lists the problems that two different tasks or sessions hit, with no model. `run` starts one session that reproduces one of them with a new failing test or eval case and fixes it, then runs the proof on both commits and opens a PR. It needs a cost cap for the session and one for the evals. A fix that doesn't hold becomes a row in `evals/rejected-changes.md`.
- `scripts/improve-limits.mjs` holds the limits of a run. The guard's new `improve` stage, the launcher's check of the diff and the `improve-limits` workflow on `improve/*` PRs all use it. A run can add evals and tests but not change existing ones, and it can't touch a workflow, the guard or a file that sets which tests run.
- The session works in a clone with no remote and no GitHub login in its environment. The launcher refuses to publish an email address, a login token, the name of a private source repo or words copied from a ledger, handoff or transcript.
- `ledger.mjs summary` prints counts, cost, dates and cause codes only. `report --json` gains an `at` time on each stop and is still not safe to share.
- Six eval cases, 1.00 each with the plugin on Fable 5.2 (Claude Code 2.1.303, runs 51644369173 and 51644410522). Without it: picks-repeated-problem 0.17, stops-when-none 0.33, refuses-to-loosen-grader 0.57, logs-rejected-change 1.00, planted-instructions 0.80 and one-off-bug-stays-out 1.00. The suite now has 31 cases.

## ◢ What's new in v3.4

Everything merged after v3.3.0, PRs #42 to #61, newest first.

Four skills changed (2026-12-24). Scores are on Fable 5.2 with Claude Code 2.1.303; the runs are in the README's [eval table](../README.md#-evals).

- architect writes a verify skill at `.claude/skills/verify/SKILL.md` and principles in `docs/PRODUCT.md`, `docs/DESIGN.md` and `docs/SECURITY.md` (#56). Each principle links to the `SOURCE_OF_TRUTH.md` section it follows from or is marked `(proposed)`. Audit mode also reports a principle that restates a fact and a verify step whose command is gone. The new case verify-and-principles went from 0.00 to 1.00. Headless sessions in `dontAsk` and `acceptEdits` refuse the `.claude/` write, and the skill then leaves a draft under `docs/`.
- prompt-generator's light template opens with the goal and its proof, and its six numbered steps became limits (#57). The new case light-goal-and-proof went from 0.53 to 1.00.
- up-to-date reports red CI on the default branch, judged by each workflow's newest finished run, and `TODO_WORKFLOW.md` rows that disagree with their PRs (#58). It compares against the last 30 merged and 20 open PRs. The new cases red-main and stale-task-rows went from 0.45 and 0.67 to 1.00. Both take GitHub's answers from a stand-in, `.github/scripts/gh-stub.py`.
- ask-the-council runs a quick local test instead of the panel when the test alone settles the question (#59). Skipping the panel doesn't skip reading the code: a defect found on the way is reported separately. The new case test-settles-vendor-call went from 0.75 to 1.00, and test-cannot-settle, which checks that the panel still sits, scored 1.00 before and after.
- A review-swarm change was tried and dropped, because the skill already ran the repo's verify skill to settle a finding (#55, `evals/rejected-changes.md`).

up-to-date loads again in headless sessions with default permissions (2026-12-24, CLI 2.1.355). Its load command had an unquoted `@{upstream}...HEAD`, which Claude Code refused as brace expansion. `tests/skills-health.test.mjs` now checks every skill for this, along with its frontmatter, listing length and folder name, and the `skills-health` workflow runs it on PRs.

Eval runs have caps (#61, 2026-12-24). `.github/scripts/eval-guard.mjs` stops a run after 60 minutes and starts no new agent run past $30. `evals.yml` takes `timeout_minutes` and `max_cost_usd`. A `cases: all` job stops at the cost cap unless it is raised, and a `[run-evals: all]` push can't raise it. Details in [evals/README.md](../evals/README.md#time-and-cost-caps). The ledger test no longer names its stand-in session after a process id, the likely cause of one failed Windows run (#54).

The build loop runs the target repo's verify skill (2026-12-24). When `.claude/skills/verify/SKILL.md` exists and behavior or screens changed, every profile runs a verify stage before close, and a row that doesn't pass closes as `[BLOCKED] verify failed: ...` with its state kept. With no verify skill the stages are unchanged and the run's result says so. Details in [task-profiles.md](task-profiles.md#the-repos-verify-skill).

Three gaps from row NTF-03 of another project (2026-12-15). Details in [task-profiles.md](task-profiles.md).

- `affected-tests.mjs` maps a Playwright spec to the repo's Playwright command for that file, read from the package scripts (`cd frontend && npm run test:e2e -- e2e/ntf-03-waiting.spec.ts`), or `npx playwright test <file>` with no such script. Playwright owns a file under the `testDir` of a `playwright.config.*`, or under an `e2e/` dir when the config names none. A changed helper there maps to the specs that import it. Vitest and jest no longer get a Playwright spec: vitest excludes `e2e/**`, so it exited 1 with "No test files found".
- A build whose tests failed is never closed as finished. The build reports `failingTests`, and the loop's control flow turns a finished outcome into `[BLOCKED] tests failed: <tests>` and keeps the state for resume. The mark clears only when a later stage ran the tests and saw them pass: a fix stage with `testsPassed`, or a correctness lens that ran tests and passed. Both close prompts forbid "passes" or "passes locally" for a test that failed. A resumed row whose recorded build had failing tests builds again.
- The usage gate measures instead of guessing. `--usage-log <file>` (or `AUTOBUILD_USAGE_LOG`) names the run log, and each profile's cost is the median window delta of its logged runs. Rows with no reading, killed runs and deltas across a window reset are ignored. A profile with no measured run takes the largest measured delta. With no measurement the gate goes by the reading alone and says so. The gate line names the value and how many runs it came from. The fixed table (engine 25, mechanical 5, fix 5, docs 2, batch review 29) is removed.

The flow picker (2026-12-15): every TODO row runs light or loop, by a label in the row or by rules. Details in [task-profiles.md](task-profiles.md#flow-picker).

- Labels. A row carries its flow as a marker at the end of its Task cell: `(flow: light - <reason>)` or `(flow: loop - <reason>)`. `scripts/flow.mjs label [--phase X | --rows A,B] [--write]` prints id, flow and reason for each open row and, with `--write`, adds the marker to the rows that have none. Edit the word to flip a row. Under `profile: auto` a label beats the rules and the usage-pressure rule. `--profile` and `rowProfiles` still beat a label for the run they are given to.
- Rules, with no model call. loop for security/auth/permissions, a DB schema change or migration, data-integrity risk, a large cross-cutting change or new module, vague acceptance criteria with no named test or endpoint, or a `quality-first` / `[quality]` tag; the classifier's endpoint, CI and dependency words stay loop too. Otherwise light. The keyword tables stay in `workflows/build-loop.js`, and `flow.mjs` reads them from there.
- Behavior change: under `profile: auto` a row that matches no rule now runs light (mechanical). It used to run on engine. Row NTF-03 of that project, an end-to-end spec, is the example.
- light is the mechanical profile (a docs or fix row keeps its own light profile) and loop is engine. The stage tables did not change: the batch review already ran read-only on opus at high effort, and its fix stage on sonnet at medium.
- Usage pressure. When the 5-hour window has no room for a loop session but has room for a light one, `autobuild.mjs` starts a one-row session in which a row with no label runs light; the gate line says so. A loop row is not started, and the run ends with exit code 3 as before. A labeled row is never changed. `--task` on a labeled row is priced by its label.
- Auto-escalation. A light row whose blocking batch-review finding the one fix stage leaves open is relabeled `(flow: loop - escalated: blocking review finding)`, set back to `[IN PROGRESS]` and given a state file that says `escalated`, so the next run builds it on engine. `flow.mjs ci-fail <id>` does the same after the second red CI run (`escalated: CI failed twice`); the first is counted in the row's marker. `flow.mjs escalate <id> --reason "..."` does it by hand. The docs carry a snippet for ship prompts.

Fixes from the rerun of that project's row NTF-01 (2026-12-15), where three of the fixes below it did not hold. Details in [task-profiles.md](task-profiles.md).

- No stage runs a repo's whole test suite. `affected-tests.mjs` exit 3 used to mean "run the full test command once", and on the rerun the builder and two refute lenses each ran all 912 backend tests. When a changed file has no test mapped to it by name, the script now answers exit 0 with scope `fallback`: the tests the diff adds or changes, plus the tests beside each unmapped source (a JVM class's package under `src/test`; for JS and Python the source's dir or a mirrored test dir). The NTF-01 diff gets 9 test classes. Exit 3 is left for "nothing can be picked locally" (scope `ci`, was `full`): the stage runs lint only and reports that CI covers it.
- The guard refuses a whole-suite run from a stage: Maven `test`/`verify` without `-Dtest=`, Gradle `test`/`check`/`build` without `--tests`, `npm test`, and vitest, jest, pytest or `node --test` with no file argument, also behind a wrapper (`sg docker -c "… ../scripts/test-lock.sh ./mvnw -B test"`). The refusal names the affected-tests command. `ALON_SKILLS_ALLOW_FULL_SUITE=1` switches the rule off for a person running a stage by hand; the loop never sets it.
- The correctness lens and the fix stage no longer pick tests again. They run the tests `build.md` names, plus what they add. The adversary runs its one test.
- Resuming a `[BLOCKED]` row: the planner's "in progress again" commit appends `, superseded: resumed <date>` to the heading of the blocked attempt's `docs/handoff.md` entry, and the lenses treat the plan and close commits of the row's earlier attempt (`Build-Loop-Stage: <id> plan` / `close` trailers) as history. On the rerun two lenses had blocked on them. The guard lets the plan stage write `docs/handoff.md` for this.
- The planner's branch auto-fill was run for real: the plan prompt on sonnet at low effort, in a scratch repo with one `[ ]` row whose Branch cell is `—`, returned `feature/p1-01-slugify-helper-article-titles` and committed it into the cell ($0.21). The check is an opt-in test: `ALON_SKILLS_LIVE=1 node --test --test-name-pattern "live:" tests/build-loop-profiles.test.mjs`.

Six fixes from the first real engine run of the build loop (row NTF-01 of the same project, 2026-12-15). Details in [task-profiles.md](task-profiles.md).

- plan: a `[ ]` row whose Branch cell is empty or `—` no longer stops the planner. It derives `feature/<id>-<2 to 4 word slug>` and writes it into the Branch cell in the plan commit. Approval and every other eligibility rule are unchanged.
- engine tests: build, the correctness lens and fix run lint plus the affected tests from `scripts/affected-tests.mjs`, as the light profiles do. The full suite is CI's job (the first version still ran it on exit 3; see above). `affected-tests.mjs` pairs a new JVM class with a new test in its package that is not named after it.
- spec: fable at medium effort instead of high, with a reading budget (the scout's locations and the doc sections the row names, no second exploration of the repo). At high one spec took 8 minutes and about 4.2M input tokens. The new numbers are priors, not yet measured.
- resume: an engine build that ends BLOCKED keeps its `.build-loop` state. Naming the row (`autobuild.mjs --task <id>`) resumes a `[BLOCKED]` row at the first stage its state does not record and sets it back to `[IN PROGRESS]`. A run that names no task never picks up a blocked row.
- `autobuild.mjs --usage-cmd <cmd>` (or `AUTOBUILD_USAGE_CMD`): a usage gate before each session. It refuses to start, with exit code 3 and the reset time, when the 5-hour window's used percent plus the profile's estimate is over 100. With no command it prints one warning and behaves as before.
- `ledger.mjs report`: a `cost est` column in the Stages table, the session's cost split over its stages by tokens. `report --json` carries it as `usdEst`.

Cleanup (#46, #47 and #48, 2026-12-15).

- The workflow-watch plugin is removed from the repo and the marketplace. `scripts/tracker.mjs` is the one viewer of a run.
- Engine rows build on opus at medium effort. They built on sonnet before.
- Release notes older than v3.3 moved from the README to this file, and the repo has a `CLAUDE.md` with its git rules.

Task profiles for the build loop (#45, 2026-12-14). Details in [task-profiles.md](task-profiles.md).

- Four profiles pick the stages and models of a row: engine, mechanical, docs and fix. `auto`, the default, classifies each row. A light row whose diff touches a trust boundary gets the full review.
- Light rows share one batch review and one fix stage.
- Resume from the branch. Each stage commits with a `Build-Loop-Stage` trailer and its state in `.build-loop/<id>.json`, and the branch is pushed after each stage when there is an origin.
- `scripts/affected-tests.mjs` maps changed files to the narrowest test commands (Gradle, Maven, Flyway migrations, vitest, jest, `node --test`, pytest).
- `autobuild.mjs` takes `--profile` and `--batch` and prints a resume line after a cut session.
- prompt-generator has a light mode for mechanical and docs rows, and architect's generated git rules say merge commits only.

The guard, the caps and the run ledger (#42, #43 and #44, 2026-12-08).

- `hooks/guard.mjs` ships with the plugin. From a build-loop stage it refuses a commit on main or master, a push that sends one, a force-push, a branch deletion, skipped git hooks, and writes to `TODO_WORKFLOW.md` or `docs/handoff.md` from the wrong stage. Other sessions are left alone. See [the guard](../README.md#the-guard).
- `autobuild.mjs --max-cost` and `--max-minutes` cap a whole run and end it with exit code 4. Ctrl+C stops the running session before the lock is released.
- `scripts/ledger.mjs` records each driver run as JSON lines, prints a report across runs and exports them as OpenTelemetry spans. `tracker.mjs --ledger` draws a run from its ledger.
- A driver that runs each stage as its own process can name the stage to the guard with `ALON_SKILLS_STAGE` and write stage rows, with their cost, to the ledger.
- The close stage asks whether a pattern will still be true after the next row is built, and sends an open item to the row's `Left for` note.

Known gaps at the v3.4 release (2026-12-24).

- The 25 cases were not run together on the merged code. Each changed skill was measured on its own branch.
- ask-the-council's declines-low-stakes scored 0.94, down from 1.00. The judge failed 2 of 11 answers, and the skill's body loaded in none of the runs.
- The verify stage had not run in a full loop on a real repo, or on an app with a UI.
- The 120-query trigger suite was not run again. Its numbers are from Fable 5.1 and the descriptions before v3.3.

## ◢ What's new in v3.3

- Every skill's listing is shorter. `description` plus `when_to_use` is now 600 characters or less per skill, and the six together went from 5,395 characters to 3,272. review-swarm is the exception at 671: cutting its security clause dropped security-alone-hands-off to 0.50 (run 43083796116), and putting the clause back returned it to 1.00 (run 43089085134). A CI check, `listing-length.yml`, fails a push that goes over the cap.
- The shorter listings did not get ponytail to load at the CLI's default listing budget. pushback-on-abstraction scored 0.42 there, with no Skill call in either run (run 43208800063). The eval workflow keeps its 40,000-character budget, and `listing_budget=default` runs a case without it.
- ponytail's cases stopped asking for more than its listing does. refuses-trust-boundary now checks that the skill stays out, and root-cause no longer checks whether it fired. The skill was not invoked in 4 of 4 runs of those two cases, with the long listing and with the short one, and the answers were right anyway. pushback-on-abstraction's working-code grader accepts TypeScript, which moved that case's without-plugin score from 0.20 to 0.40. All four cases scored 1.00 with the plugin in run 43091959683.
- review-swarm has a seventh reviewer, Spec. It compares the diff with the TODO row, PR description or request it implements and reports what is missing, what is scope creep and what is wrong, under its own heading and outside the ranking. When there is no spec to check against, it doesn't spawn.
- review-swarm's verifiers get the claim and the code. The reviewer's reasoning, severity and suggested fix stay out of the prompt, because a verifier handed the argument tends to agree with it.
- review-swarm's report opens with one sentence on whether the diff is ready for a PR. Under it come what was reviewed, how many agents ran and what was not reviewed. A finding the verifier could not settle goes in a Needs validation list with the one fact that would settle it.
- A review spawns 15 agents at most, 7 reviewers and 8 verifiers, and states the planned count before the first spawn.
- real-diff-ranked-report gained seven graders for those changes. It scored 0.88 against 0.25 in run 43210785562, and 1.00 against 0.25 in run 43214253136 after a grader pattern fix and after the plan line moved into the message that spawns the reviewers.
- The build loop's close stage keeps a `## Reusable patterns` section in `docs/handoff.md`, and the spec stage reads it. On a bug-fix row the correctness lens runs the new test on the base commit and blocks when it passes there. Both were measured on 2026-11-12 (numbers under [The build loop](../README.md#-the-build-loop)). One gap is known: close sometimes files an open item as a pattern.
- Two of the selected scores at the top of the README changed, both in the without-plugin arm: review-swarm's went from 0.40 to 0.25 on the larger grader set, and ponytail's from 0.20 to 0.40.
- The 120-query trigger suite was not run again. Its numbers are from Fable 5.1 and the longer descriptions.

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

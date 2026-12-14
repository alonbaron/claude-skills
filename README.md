<p align="center">
  <img src="./assets/hero.svg" alt="alon-skills: six Claude Code skills and a build loop, 19 of 19 eval cases passing, one selected case per skill scored with and without the plugin" width="900">
</p>

<p align="center">
  <b>Six Claude Code skills and a build loop, measured with and without the plugin, plus a live tracker that sits beside the chat.</b>
</p>

<p align="center">
  <img alt="Claude Code plugin marketplace" src="https://img.shields.io/badge/Claude_Code-2_plugins-125190?style=flat-square&labelColor=0E1024">&nbsp;
  <img alt="6 skills + 1 workflow" src="https://img.shields.io/badge/skills-6_+_1_workflow-4174A6?style=flat-square&labelColor=0E1024">&nbsp;
  <img alt="alon-skills v3.3.0" src="https://img.shields.io/badge/alon--skills-v3.3.0-125190?style=flat-square&labelColor=0E1024">&nbsp;
  <img alt="workflow-watch 0.11.6" src="https://img.shields.io/badge/workflow--watch-0.11.6-4174A6?style=flat-square&labelColor=0E1024">&nbsp;
  <a href="#-evals"><img alt="evals: 19/19 passing" src="https://img.shields.io/badge/evals-19%2F19_passing-067647?style=flat-square&labelColor=0E1024"></a>&nbsp;
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-067647?style=flat-square&labelColor=0E1024">&nbsp;
  <a href="https://github.com/alonbaron"><img alt="by alonbaron" src="https://img.shields.io/badge/by-alonbaron-125190?style=flat-square&labelColor=0E1024&logo=github&logoColor=white"></a>
</p>

---

## ◢ Install

```text
/plugin marketplace add alonbaron/claude-skills
/plugin install alon-skills@alonbaron
/plugin install workflow-watch@alonbaron
```

Works in the Claude Code CLI and the VS Code extension. Tested on macOS and Windows.

---

## ◢ Measured with and without the plugin

The [`claude plugin eval`](https://code.claude.com/docs/en/plugin-evals) suite has 19 behavioral cases, and each one runs with the plugin and without it. All 19 pass at the 0.7 threshold on Fable 5.2. The scores below are one selected case per skill, not an average:

| One selected case per skill | With the plugin | Without |
|:---|:---:|:---:|
| A real diff with an N+1 query goes to **review-swarm**: parallel reviewers, verifiers, ranked report | **1.00** | 0.25 |
| Someone asks for a pluggable-backend cache interface with one caller; **ponytail** ships the simple version | **1.00** | 0.40 |
| A decision that should end by handing the build to another skill: **ask-the-council** | **1.00** | 0.33 |
| A feature spec from scratch: **architect** asks the few questions that matter and right-sizes the docs | **1.00** | 0.40 |
| A branch that was never pushed: **up-to-date** says so and compares against `main` instead of faking a sync | **1.00** | 0.75 |

Across 120 trigger prompts, measured on Fable 5.1 before v3.3 shortened the descriptions, each skill fired on 75 to 100% of the runs meant for it and never on the ones meant for another skill. Full table and method under [Evals](#-evals).

---

## ◢ The skills

`alon-skills` holds six skills and one unattended build loop, tuned to one consistent working style: model-first, failure-path-aware, YAGNI. The second plugin, `workflow-watch`, is the tracker (see [Watching a session or a run](#-watching-a-session-or-a-run)). You can install either one alone.

| Skill | Invoke | What it does |
|:---|:---:|:---|
| **architect** | `/architect` | Design docs *before* code — domain model + invariants → failure-path design → API contracts → a sequenced workstream. `architect audit` checks existing docs against the code. |
| **review-swarm** | `/review-swarm` | Seven parallel specialist reviewers on Sonnet (six when there is no spec to check the diff against) → Opus verifiers that try to refute each finding → a ranked, `file:line` report. 15 agents at most. Never edits. |
| **ask-the-council** | `/ask-the-council` | Four (or six) Opus advisors forced to disagree, then a Chairman in the main thread who **commits** to one recommendation with the tradeoff named. |
| **prompt-generator** | `/prompt-generator` | Vague ask → rigorous prompt. Anti-hallucination, anti-tokenmaxing, strict agent rules baked into the prompt itself. |
| **up-to-date** | `/up-to-date` | Preflight repo sync + situational brief before you start. Read-only by default — never touches a dirty tree without your OK. |
| **ponytail** | `/ponytail` | Lazy-senior-dev mode: the simplest thing that actually works. *(Vendored from [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail), MIT. Not mine; see License.)* |

Each skill also triggers from plain language — e.g. *"spec this out before we build"*, *"swarm review this diff"*, *"ask the council whether…"*, *"catch me up on the repo"*, *"be lazy here"*.

**Proactive by default.** The skills fire on task *shape*, not just keywords: starting a new feature invokes **architect**, opening work in a repo with a remote invokes **up-to-date**, finishing a non-trivial implementation invokes **review-swarm**, a solution growing past the minimum invokes **ponytail** — announced in one line, no permission asked (see [Permissions](#-permissions)). Each skill carries a "when not to use" boundary so it stays out of the way on trivial work.

### Trigger map

| Skill | Fires on | Stays quiet on |
|---|---|---|
| architect | a new app, feature, or workstream with no design docs; "architect", "design doc", "spec this out", "roadmap", "audit the docs" | a small fix already covered by current docs; pure implementation of a designed phase |
| review-swarm | "review / check / assess this diff, branch, PR"; a non-trivial implementation just finished | a trivial diff (docs, rename, one-liner); "fix it" asks; security-only asks (`/security-review`); `/code-review` named explicitly |
| ask-the-council | high-stakes, expensive-to-reverse decisions with competing options; "ask the council", "get a panel" | fact-finding; one-obvious-answer calls; anything reversible in an afternoon |
| prompt-generator | a prompt, task spec, or "have it do X" destined for another agent or LLM; "write a prompt", "improve this prompt" | text a human will read; work you'll do yourself this session |
| up-to-date | work about to start in a repo with a remote; "up-to-date", "sync first", "pull latest", "catch me up" | a repo with no remote (one line, then start); a mid-task re-check |
| ponytail | a solution outgrowing the minimum: one-caller abstractions, a dependency for a few lines, scaffolding "for later"; "ponytail", "be lazy", "yagni", "do less" | trust boundaries; the full version explicitly asked; tidying an already-written diff (`/simplify`) |

---

## ◢ The build loop

<p align="center">
  <img src="./assets/build-loop.svg" width="100%" alt="">
</p>

Light rows (templates, seed data, copy, docs, small fixes) run on cheaper profiles; see [docs/task-profiles.md](docs/task-profiles.md).

`/alon-skills:build-loop` builds `TODO_WORKFLOW.md` rows one at a time without supervision, in any repo that carries the architect doc set. Each stage is a fresh subagent with an empty context; state between runs lives in the repo, never in chat. Fable 5.2 makes the calls everything downstream inherits (which row, what done means, who wins a dispute), Opus 5.5 reviews and repairs, Sonnet 5.5 builds, Haiku 5.5 searches and counts. Stages name model aliases, so each follows the newest model of its tier.

| Stage | Model | Reads | Writes | Returns | Stops the loop when |
|---|---|---|---|---|---|
| plan | fable, effort high | `TODO_WORKFLOW.md`, git status/branch/log, the `## Commands` table in `CLAUDE.md`, `<scratch>/<id>/plan.json` of a stale row | TODO row → `[IN PROGRESS]` (commit), the branch, `plan.json` | taskId, taskRow, branch, baseCommit, docsToRead, leftForThisTask, commands, resuming, stopReason, staleBlocked | dirty tree; `TODO_WORKFLOW.md` or `SOURCE_OF_TRUTH.md` missing; no `## Commands` table and no single root manifest; no eligible row (names the first two rejected); a stale `[IN PROGRESS]` row it cannot safely resume (closed `[BLOCKED]` for a human) |
| scout | haiku, low | grep/glob excerpts, doc headings | nothing | files with scope, tests, docSections, notes | returns nothing → row back to `[ ]` with a note |
| spec | fable, high | SoT sections, the scout's locations, existing `spec.md` when resuming, the `## Reusable patterns` section of `docs/handoff.md` | SoT → Roadmap → NN docs (committed when a fact changes), `<scratch>/<id>/spec.md` (8 sections, incl. acceptance criteria and unverified APIs) | specPath, docsChanged, unverifiedApis, verifyCommands, stopReason | a missing decision it refuses to guess → row back to `[ ]` with the decision named |
| research | sonnet, medium; skipped when unverifiedApis is empty | manifests, type definitions, context7 | `research.md` | researchPath, unverifiedRemaining | never |
| build | sonnet | `spec.md`, `research.md`, the files the spec names | code + tests, micro-commits, `build.md` | ok, commits, testsPassed, lintPassed, deviations, blockedReason | blockedReason or not ok → `[BLOCKED]`; budget below the build-to-close tail (only when the session set a token target) |
| measure | haiku, low; independent of the builder | `git diff --stat` and `--name-only` base..HEAD | nothing | filesChanged, linesChanged, docsOnly, touchesTrustBoundary, trustPaths, languages | never (a missing result assumes a trust boundary, so the security lens runs) |
| refute | correctness + acceptance on sonnet (on a bug-fix row, correctness also runs the new test on the base commit in a throwaway worktree, and a test that passes there is a blocking finding); invariants on opus; security on sonnet only when a trust-boundary path changed; adversary on sonnet round 1 only, skipped under 30 changed lines or docs-only, and run after the other lenses so its test file never races their test runs (writes one breaking test, keeps it uncommitted only if it fails); critic on opus round 1 only (spec vs the TODO row) | `spec.md`, `build.md`, the diff, the SoT invariants, the commands | nothing except the adversary's test file | per lens: verdict, testsRan, blocking, advisory; correctness also returns baseCheck | all lenses return nothing → `[BLOCKED]` |
| merge (script) | — | the lens votes | — | a cited `file:line` finding always blocks; an uncited `fail` counts as a vote and blocks only when two or more lenses agree; rounds 2+ run correctness, acceptance, invariants plus any lens that blocked the round before | — |
| arbiter | fable; only when a finding the fixer disputed comes back | the finding, the dispute, the diff | nothing | upheld or dismissed per finding, with a reason | never |
| fix | opus, high; at most `maxFixRounds` (default 2) | the blocking findings, `spec.md` | fixes + tests, commits (adopts the adversary's test) | fixed, notFixed (key + reason), commits | blocking findings still standing after the last round → `[BLOCKED]` |
| close | sonnet, low; the only writer of `TODO_WORKFLOW.md` and `docs/handoff.md`; runs on every exit after plan succeeded | `build.md`, `spec.md` §1 and §8, the outcome | the row's status and `Left for <id>: …` note, a newest-first `docs/handoff.md` entry, up to 3 new bullets in that file's `## Reusable patterns` section (12 at most; an open item goes to the `Left for` note instead, and a bullet a lens called stale is removed), one commit; deletes an adversary test nobody adopted | ok, commit | — |

The only stop that means "run again" is `reached maxTasks`. Everything else means a human should look at `TODO_WORKFLOW.md` and `docs/handoff.md`.

**In a session:**

```text
/alon-skills:build-loop            # up to 3 tasks
/alon-skills:build-loop 1          # one task
/alon-skills:build-loop 2.1        # that row
/alon-skills:build-loop {"maxTasks":1,"models":{"build":"opus"},"skipLenses":["adversary"]}
```

Args and defaults: `maxTasks` 3 · `task` null · `models` {} (per-stage overrides: plan, scout, spec, research, build, measure, refute, invariants, critic, arbiter, fix, close) · `dryRun` false · `maxFixRounds` 2 · `skipLenses` [] · `scratch` `.claude/scratch/build-loop`.

One thing to know about in-session runs (measured 2026-10-04, CLI 2.1.289): the Workflow harness hands every subagent the prompt that started the turn, verbatim and with priority over the script's text. Start the loop from a message that says to run it; a message such as "wait for my approval" reaches the planner, which obeys it and stops before opening a branch. The headless driver below is unaffected, since its prompt is the driver's own.

**Unattended, one fresh process per task:**

```text
node <plugin-root>/scripts/autobuild.mjs --tasks 5 [--task 2.1] [--profile auto|engine|mechanical|docs|fix] [--batch <n>] [--dry-run] [--repo <path>] [--config <path>] [--plugin-dir <path>] [--max-cost <usd>] [--max-minutes <n>]
```

The driver runs `claude -p` once per task (permission mode under [Permissions](#-permissions)), asks it to run the workflow with `maxTasks: 1`, parses the JSON it returns, and stops on anything but `reached maxTasks`, on a non-zero exit, or on a usage-limit reply. `--config` defaults to `<repo>/.claude/build-loop.json` and is merged into the workflow args, so per-repo model overrides live there. A lock file under `<repo>/.claude/scratch/build-loop/` stops two drivers from running on the same tree; the log is `autobuild.log` next to it. While a session runs, each stage is printed as it starts and finishes, from the rows the run ledger gains (below).

`--max-cost` and `--max-minutes` cap the whole run, every session together. Both end it with exit code 4 and a line that names the cap, such as `stopped: --max-cost $10 reached during session 3 ($10.42 reported in this run)`.

| Flag | Counts | How it stops |
|---|---|---|
| `--max-cost <usd>` | the cost each session reports, added up (API-equivalent dollars on a subscription) | Each session gets what is left as `--max-budget-usd`, so claude ends a session that crosses it. The driver starts no session once the total has reached the cap. |
| `--max-minutes <n>` | wall-clock time from the driver's start | The driver starts no session after the deadline. A session still running at the deadline is stopped (on Windows with `taskkill /T`, because the child process is the shell that runs the claude shim). |

A session that a cap cuts off leaves its row `[IN PROGRESS]`. The next run's planner resumes it when the tree is clean. If the cut left uncommitted changes, the next run stops on the dirty tree and waits for you. A cap that does not parse, such as `--max-cost ten`, ends the run before any session with exit code 2. So does one outside its range: `--max-cost` starts at 0.01 and `--max-minutes` stops at 35000, about 24 days, past which Node's timer would fire at once. A session that fails for a reason of its own is reported as that failure, with exit code 1, even when its cost crossed the cap. Ctrl+C stops the running session the same way a lapsed `--max-minutes` does, and then releases the lock.

**The run ledger:** every run of the driver writes `<repo>/.claude/scratch/build-loop/runs/<id>.jsonl`, one JSON object per line, appended as the run goes. The id is the run's start time and the driver's pid. A ledger that cannot be written never stops a build: the driver says so once and carries on without it.

| Row | Written | Holds |
|---|---|---|
| `run` | when the driver starts | id, repo, branch and the flags (`tasks`, `task`, `dryRun`, `maxCost`, `maxMinutes`) |
| `stage-start` | within 15 seconds of a stage starting | session number, stage, label, phase |
| `stage` | within 15 seconds of a stage ending | stage, model, effort, tokens (input, output, cache read, cache write), duration, tool calls, `measured`, what the stage returned, and an outcome: `ok`, `fail`, `disputed`, `empty`, `died` or `cut` |
| `session` | when claude exits | cost, turns, exit code, task, the reason, and an outcome: `ok`, `stopped`, `cap:max-cost`, `cap:max-minutes`, `limit`, `failed` or `interrupted` |
| `run-end` | when the driver exits | outcome, exit code, reason, the cost reported, how many sessions reported none, and `stagesWithoutCost` |

The `run-end` row is the `stopped: --max-...` line in a form a script can read. Its `reason` is that line and its `outcome` is `cap:max-cost` or `cap:max-minutes`. A stage that was running when its session ended gets the outcome `cut`. A stage whose transcript could not be read has `measured: false`, and its tokens, tool calls and duration are `null`, not zero. A session whose loop ended itself (no eligible row, a blocked build) is `stopped`, and its `reason` says which. Cost is what claude reports, and claude reports it once per session, so `usd` is `null` on every stage row. A session stopped by `--max-minutes` reports no cost either: its `usd` is `null`, and `run-end` counts it in `sessionsWithoutCost` so that the total says what it is missing. A driver that runs each stage as its own process writes a cost on every stage row, and the session's cost is their sum. A stage that died or was cut reported none, so the `session` and `run-end` rows count those stages in `stagesWithoutCost`, and `ledger report` marks that run's cost with `+?`.

```text
node <plugin-root>/scripts/ledger.mjs report [--repo <path>] [--last <n>] [--json]
node <plugin-root>/scripts/ledger.mjs export [--repo <path>] [--out <file>] [--endpoint <url>] [--header "Name: value"]
```

`report` reads every ledger of the repo and prints four tables: the runs, the stages (how often each ended in each outcome, its median duration and its tokens), the sessions that did not end `ok`, and the refute lenses (runs, failed verdicts, blocking findings). A session that did not end `ok` is attributed to the stage that was cut or died in it. Failing that, it goes to the last stage that failed, as long as no later stage came back `ok`: a refute that fails and is then fixed is the loop working. A session nothing points at is listed with its reason alone, which is how a plain "no eligible task" shows up. A run whose driver was killed has no `run-end` row and is listed as `unfinished`.

`export` writes the same ledgers as OpenTelemetry spans in OTLP/JSON, one trace per run, with a span for the run, for each session and for each finished stage. The span ids are derived from the run id, so a second export gives the same spans. It prints to stdout, writes `--out`, or POSTs to `<url>/v1/traces`. A stage that failed, returned nothing, died or was cut is an error span. So is a session whose outcome is anything but `ok` or `stopped`: a session that ended itself is not an error. A row with no readable time is left out and counted on stderr, and the rest is still exported. The POST does not follow redirects, so a `--header` goes only to the host you named.

The ledger has two limits. The stages run inside the Workflow tool, so the ledger's writer learns about them from Claude Code's workflow journal and agent transcripts under `~/.claude/projects`. That layout is internal. When it is not where the writer looks, the ledger holds the session rows alone and the driver prints no stage lines. The second limit is that only the driver writes a ledger: `/alon-skills:build-loop` run in your own session leaves none.

**What the repo needs** (the architect skill's templates carry all of it): `TODO_WORKFLOW.md` rows of `# | Task | Architecture Ref | Status | Branch` with the five status strings, `SOURCE_OF_TRUTH.md`, a `## Commands` table in `CLAUDE.md` (Scope | Install | Test | Lint | Format; the loop never guesses a package manager or a test command), and the `Left for <id>: …` note convention. `docs/handoff.md` is created on the first close.

**Measured once, 2026-09-23:** `autobuild.mjs --tasks 1` on a throwaway Node repo with a two-row TODO built row 1.1 in about four minutes: plan, scout, spec, build (two commits, tests green), measure, four refute lenses (all pass, five advisory notes), close. The driver reported $1.75 for the session. The driver runs every session with `{"attribution": {"commit": "", "pr": "", "sessionUrl": false}}`, so its commits carry no `Co-Authored-By` or `Claude-Session` trailer (measured: 3/3 commits had both without it, 0/3 with it, and a second build-loop task came out clean). Running `/alon-skills:build-loop` in your own session uses your settings instead; put the same `attribution` block in `~/.claude/settings.json` to get owner-only commits there too.

**Measured again, 2026-10-12:** `autobuild.mjs --tasks 1` on a throwaway Node repo built row 1.2, `truncateSlug(slug, max)`, in 11 stages: plan, scout, spec, build, measure, five refute lenses and close. The loop skipped research because the spec listed no unverified APIs, and it needed no fix round because every lens passed with no blocking finding. The run took 5:29 and 8.1k output tokens, and the driver reported $4.29 for the session. The row closed as `[FINISHED - PENDING MERGE]` after six commits, all authored by the owner with no trailer. Every alias resolved as documented (fable → `claude-fable-5-1`, opus → `claude-opus-5-5`, sonnet → `claude-sonnet-5-5`, haiku → `claude-haiku-5-5`), and every stage recorded its effort level, with scout and measure at `low` on Haiku 5.5. Two of the loop's rules came from the v3.1 run: the fixer may not dispute a finding the arbiter upheld, and the build stage names its effort (`medium`) instead of inheriting the launching session's.

**Measured again, 2026-11-11, on Fable 5.2:** `autobuild.mjs --tasks 1` ran twice on a fresh throwaway Node repo. Both runs built row 1.1, `slugify(title)`, in the same 11 stages as October: plan, scout, spec, build, measure, five refute lenses and close. Neither needed research or a fix round, and every lens passed with no blocking finding. The first run took 4:40 and the driver reported $3.56. Its close stage ended in the right state but got there the wrong way. The repo had no `docs/handoff.md` yet, so close committed the TODO row alone, amended that commit to add the handoff entry, and answered `"commit": "pending"` before the amend had returned. The close prompt now asks for one commit, made after both files are written and never amended, and for an answer only after `git status` and `git log` have been read. With that change the second run took 4:03 and $3.38, and close made one commit and returned its hash. Both rows closed as `[FINISHED - PENDING MERGE]` after four commits each, all authored by the owner with no trailer. fable resolved to `claude-fable-5-2`. opus, sonnet and haiku resolved as in October, and every stage recorded its effort. Output tokens were 31.0k and 29.5k, which can't be compared with October's 8.1k: the 2.1.296 transcripts show only a few tokens on most tool-calling messages, so the October figure looks like an undercount. The per-stage tables are in `evals/history/STEP8.md`.

**Measured again, 2026-11-12, with the patterns section and the base check:** `autobuild.mjs --tasks 2` ran on a clone of the 2026-11-11 fixture with a defect seeded into it: `slugify("Don't stop")` returned `don't-stop`, and all 7 existing tests passed with the defect in. The first session built row 1.2, the bug fix, in 10 stages (the diff was under the adversary lens's 30-line gate) and 3:06, and the driver reported $3.24. Its correctness lens ran the new regression test in a worktree of the base commit, saw it fail there (5 pass, 2 fail) and recorded `fails-on-base`. The second session built row 1.3, `truncateSlug`, in 11 stages and 5:52 for $3.47. Its correctness lens recorded `not-a-bug-fix` and made no worktree. Neither session needed research or a fix round. The close stage of 1.2 created the patterns section with two bullets, and the spec for 1.3 carried the first of them as a "Do not" item. One gap is still open. Close filed an open item as a pattern in both sessions (1 of 2 bullets, then 1 of 3). The first went stale as soon as row 1.3 resolved it, two review lenses flagged it, and the close stage of 1.3 removed it. Not measured: a test that passes on the base commit, and the section's 12-bullet ceiling. The per-stage tables are in `evals/history/STEP9.md`.

**Measured 2026-12-08, the close stage's patterns step and the guard (CLI 2.1.328):** close now puts one question to each candidate, "will this sentence still be true after the next row is built?", and sends a "no" to the row's `Left for` note. The close stage ran alone on seeded fixtures of row 1.2, with its prompt taken from `build-loop.js` and the sonnet alias resolving to `claude-sonnet-5-5`. On a fixture where the open items sit in `build.md` worded as facts, the v3.3 wording filed one as a pattern in 1 of 2 runs ("SoT rule 2.3 wording disagrees with code order"). The new wording filed none in 2 of 2 and kept the one real pattern both times. A first draft without the sentence that splits a fact from the unsettled part next to it went too far: on a second fixture it dropped the only real pattern in 2 of 2 runs, and with that sentence the pattern stayed in 2 of 2. In one of these sessions a build-stage agent tried `git checkout <branch> && git commit` and an edit of `docs/handoff.md`. The guard refused both, and the close stage of the same session wrote both files and committed. A stage's spend counts toward `--max-budget-usd`: with a budget of $0.03 claude stopped a close stage mid-run, exited 1 with `error_max_budget_usd` and reported $0.12, so one model call can overshoot the cap. A review of the guard then found commands it let through, among them `git push origin $(git branch --show-current) --force`, `cat <<EOF | bash` and a commit after a switch that failed. Each is now refused and has a row in the test. The reworked guard read the stage correctly from all 127 build-loop agent transcripts that earlier runs left on this machine. The test passes on Ubuntu and Windows in CI, 164 of 164 on each. Not measured: a full `autobuild.mjs` run with the new wording, the 12-bullet ceiling, and a live build-loop run on Linux. The day's 18 probe and close sessions reported $1.93 together. Tables are in `evals/history/STEP10.md`.

---

## ◢ Permissions

The skills and build-loop run on auto. They approve their own actions and don't stop to ask first.

- Skills fire on the shape of the task and announce themselves in one line instead of asking. review-swarm and up-to-date pre-approve the read-only git and gh commands they always run, and review-swarm switches off editing tools for the length of the review.
- `scripts/autobuild.mjs` runs `claude -p` with `--permission-mode auto`, once per task, with the Workflow tool pre-approved.
- In don't-ask mode, a skill that sets its own tool rules (review-swarm, up-to-date) is refused unless the Skill tool is pre-approved, for example with `--allowedTools Skill`. Interactive sessions ask instead. Measured 2026-09-24.

### The guard

Every stage prompt says never to commit to main, force-push, delete a branch or skip hooks, and that only close edits the TODO row and the handoff log. `hooks/guard.mjs` is a PreToolUse hook that ships with the plugin and refuses the tool call when a stage does one of those anyway.

| Refused | Forms it catches |
|---|---|
| A commit on `main` or `master` | `git commit`, `merge`, `cherry-pick`, `revert`, `am`, `pull` and `rebase` while on it, also through `git -C`, `cd … &&`, `bash -c`, a heredoc fed to a shell and `$(…)`; a commit after a switch joined with `;`, which lands on main when the switch fails |
| A push that sends `main` or `master` | one as the destination (`feat:main`), a push that names no branch while the repo is on one (`git push`, `git push origin HEAD`), `git push --all` |
| A force-push | `--force`, `--force-with-lease`, `-f`, `+refspec`, `--mirror` |
| A branch deletion | `git branch -d`, `-D` and `--delete`; `git push --delete`, `git push origin :branch` and `--prune`; `git update-ref -d refs/heads/…` |
| Skipping git hooks | `--no-verify`, `git commit -n`, `core.hooksPath`, `HUSKY=0`, `SKIP=` |
| A write to `TODO_WORKFLOW.md` outside plan and close, or to `docs/handoff.md` outside close | Write and Edit; in a shell, a redirect or a known writer (`sed -i`, `tee`, `rm`, `mv`, `cp`, `Set-Content`, `Out-File`, `git checkout -- <file>`) |

The plan stage is on the TODO list because it sets the row to `[IN PROGRESS]`.

| Question | Answer |
|---|---|
| Who it applies to | A build-loop stage, in a session or under the driver, and every tool call of a process started with `ALON_SKILLS_GUARD=1`, which `autobuild.mjs` sets. Other sessions are left alone: the architect skill writes `TODO_WORKFLOW.md`, and you delete your own branches. Set the variable yourself to get the git rules in a session of your own. |
| How it knows the stage | From the stage agent's own transcript, whose first line holds the stage prompt (`Stage: close.`). The hook input names the agent and the session transcript, and the agent's file sits under it. That layout is Claude Code internal, measured on CLI 2.1.328. |
| If that layout moves | An in-session run loses the guard. A driver run keeps the git rules and refuses every TODO and handoff write, so the plan stage, the first to edit the TODO row, fails where you can see it. |
| What a refusal looks like | Exit code 2 and one line on stderr, which Claude Code hands to the model: `alon-skills guard: blocked a force-push (--force). …` |
| What it lets through | Git aliases, `gh`, and a script that opens the file itself (`python -c`, `node -e`). `git reset` and `git branch -f` can still move main. It stops a stage that ignores a rule. A stage that sets out to get around it needs the sandbox. |
| What it refuses out of caution | A `cd` or a `git switch -` and a commit in one command, when it cannot tell where the commit would land; the reason says to run them as two commands. A command longer than 100,000 characters. Under `ALON_SKILLS_GUARD=1`, a tool call whose hook input it cannot read. |
| What it costs | Claude Code starts `node` before every Bash, PowerShell, Write and Edit call in any session with the plugin on. Outside a stage the guard exits at once, about 40 ms a call on this machine. Without `node` on the PATH the hook command fails, and Claude Code blocks a call only on exit code 2, so the call goes ahead unguarded. |
| Shells | Bash and PowerShell command text, on Windows and Linux |
| Test | `node tests/enforce.test.mjs` attempts every row of the first table and each cap, with no Claude calls. The `enforce` workflow runs it on Ubuntu and Windows. |

---

## ◢ Watching a session or a run

<p align="center"><img alt="The Tracker pane in its dark and light themes during a run: Minimize, theme, Auto-open and Hide buttons, then the console. SESSION is one rule with the session name, 8 done, 2 live and the clock. NOW shows the live turn, its tool and the agent's plan with two steps done, one under way and one to go. DECISIONS lists an answered question, a refused git push --force and the question the last turn left. CHANGES shows 66 tests passing where 61 did, the four files edited most, the last commit and 15 commands. QUALITY is folded to its button with its count. USAGE has three meters for the context window and the 5-hour and 7-day limits with a pace notch each, then cost, tokens and cache share. TURNS lists three entries newest first: a running turn with a live verifier agent, a review turn with the review-swarm skill, three agents and a commit on a tree, and the first turn with the ponytail skill." src="assets/workflow-watch.png" width="880"></p>
<p align="center"><sub>Drawn by the pane's own card code from a real session's timings, models and item kinds. The session id, labels and results are made up.</sub></p>

The tracker follows any open session, not only Workflow runs, and shows everything that happens while an agent builds: main-thread turns (`TURN`), skills fired (`SKILL`), spawned subagents (`AGENT`, such as parallel review-swarm lenses and verifiers or council advisors), git commits (`COMMIT`), and Workflow stages (`STAGE`). Above, review-swarm is late in a branch review. All six lenses are done, and three verifiers are still checking their findings. A header card holds the counts and output tokens, a timeline plots the last ten items on a shared clock, and every item then gets a rounded card, newest first, under a pill naming its phase (`Turn N`, `Skill · <name>`, or the Workflow phase). `scripts/tracker.mjs` draws the same feed as an HTML page, in run order: a header KPI strip, a **Timeline Waterfall** colored by model tier and outcome, and a card per item with metric pills (duration, tool calls, output tokens) and a fold that reveals the span bar, the tool call trail (`Bash`, `Read`, `Grep`, etc.) and the full output. Only running items start open. Three ways to get it:

- **`scripts/tracker.mjs`**, from any shell: `node <plugin-root>/scripts/tracker.mjs [--session <id> | --run <dir|wf_id>] [--out tracker.html] [--png tracker.png] [--watch]`. With no flags it picks the newest Claude Code session (CLI or VS Code extension) under `~/.claude/projects/<project>/`. `--session <id>` (or an id prefix) renders that session's full activity feed: `<session>.jsonl`, `<session>/subagents/agent-*` and any `workflows/<run>/journal.jsonl`. `--run` renders a single workflow run, by directory or by its `wf_…` name. `--ledger [path]` draws a run of `autobuild.mjs` from its ledger instead of its journal: a ledger file, or the newest ledger of a repo (the one in the current directory when no path is given). With no flags, in a repo where a driver run is still going, the tracker draws that run. Otherwise it draws the repo's newest ledger when that is newer than every session. Only `<repo>/.claude/scratch/build-loop/runs` is looked at, never some other `.jsonl` in the current directory. A ledger with no `run-end` row whose driver is gone is over, and the stage it left open is drawn as stopped. `--png` adds a screenshot via Playwright (`--playwright <path>` when not in default module resolution). `--watch` re-renders every five seconds, until the last stage ends for a workflow run, until the run ends for a ledger, or until Ctrl+C for a session.
- **In VS Code** (the Claude Code extension): run `node scripts/tracker.mjs --watch` in the integrated terminal and open `tracker.html` with **Simple Browser** or **Live Preview**. With `--watch` the page reloads itself every five seconds and keeps your scroll position and open folds.
- **`mods/workflow-watch`** (0.11.6), inside Claude Code: a mod (a plugin of function hooks) that opens on `session.start` (unless you turn auto-open off) and follows the active session and its workflows live in the `Tracker` pane beside the chat. It draws nothing else, so the chat gets no band above the prompt, status line entry or toasts. In VS Code the pane is drawn as rounded cards, newest first, with a dark/light toggle and a timeline you can fold. `/plugin install workflow-watch@alonbaron`, or `claude --plugin-dir mods/workflow-watch` for one session; `/tracker` (or `/workflow-watch`) opens the pane and prints the report as text. On Windows it finds the home directory from `USERPROFILE` when `HOME` is unset, as in the VS Code extension host.

### Minimize and hide

<p align="center"><img alt="The pane minimized to one strip, twice: on the left in dark mode mid-run, the NOW card with the live turn, its tool and the plan with the step under way; on the right in light mode after the session went idle, the finished turn's closing line, every plan step done, and a DECISIONS card with the one question waiting for an answer." src="assets/workflow-watch-minimized.png" width="880"></p>

The pane sizes itself to what the session is doing. While anything runs you get every card. After 20 seconds with nothing running it folds down to one strip: the session name, its counts, and the item that finished last. **− Minimize** and **+ Expand** override that until the session next starts or stops working, and then the pane goes back to sizing itself. **✕ Hide** closes the pane for the rest of the session. Only `/tracker`, which always opens it at full size, or a new session brings it back. The **Auto-open** button beside it is the same setting as a row under `/config` and decides whether the pane opens by itself at all. It is on by default, so the pane opens when a session starts and when work resumes after a quiet spell. Turn it off and only `/tracker` opens the pane. The terminal folds the same way, without the buttons.

---

## ◢ Evals

`evals/` is a [`claude plugin eval`](https://code.claude.com/docs/en/plugin-evals) suite: 19 behavioral cases, three per skill (four for ponytail), each with a skill-fired grader, a PASS/FAIL rubric on the result, and a process grader wherever the behavior is a tool fact (which model a subagent was spawned with, that no file was edited). Fixtures are real git repos built by `fixture.sh` scaffolds.

```text
claude plugin eval <absolute path to this repo> --runs 2 -j 4 --allow-tools Write Edit --scaffold --model claude-fable-5-2 --judge-model sonnet --no-publish --trust-plugin --threshold 0.7 --json
```

`--runs 2`, with and without the plugin; 19 of 19 cases pass at 0.7. Every case was measured again for v3.2 on Fable 5.1 on the GitHub runner, 2026-10-14 and 2026-10-15. ponytail, ask-the-council and prompt-generator ran in run 38520925302 ($34.03 API-equivalent, 9 of 10 at 0.7). architect, review-swarm and up-to-date took three runs ($57.10 together, 8 of 9 at 0.7): 38523993370 hit the plan's session limit, and the eight cases it spoiled were run again in 38690586571 and 38727606834. v3.2.1 changed two skills and re-measured them on 2026-10-19: review-swarm's security hand-off in 39206713941 ($7.18), and all three ask-the-council cases in 39207379482 ($24.76). v3.2.2 changed review-swarm's description again and re-ran all three of its cases on 2026-10-19, since the description steers triggering on every one: 39210606875 ($19.05) measured the security hand-off and the trivial diff, and 39245286149 ($22.14) re-ran the ranked report after the first run hit the plan's session limit on it. The other four skills are unchanged since those runs. Each run's summary is on the `eval-results` branch under `results/<run id>.txt`. Details in `evals/README.md`, per-case history in [`evals/history/STEP7.md`](evals/history/STEP7.md); the 2026-10-04 numbers are in [`STEP5.md`](evals/history/STEP5.md) and [`STEP6.md`](evals/history/STEP6.md).

The table is the Fable 5.2 measurement, taken on the GitHub runner on 2026-11-10 and 2026-11-11 with Claude Code 2.1.303. All 19 cases pass at 0.7. The suite runs with a 40,000-character skill-listing budget (`listing_budget` in `evals.yml`). At the CLI default, 1% of the runner model's 200k context, the listing dropped skill descriptions and ponytail never loaded. The with-plugin scores come from runs 42838366081 (ponytail), 42991253003 (declines-low-stakes, and prompt-generator's without-plugin scores), 43002337296 (prompt-generator, run again after its Agent discipline change), 42997198963 (the other two ask-the-council cases), 42992490426 (architect, review-swarm, up-to-date) and 42995067726 (architect's new-feature case, run again because a judge call errored). v3.3 shortened every skill's listing and changed review-swarm, so the cases ran again on 2026-11-11 and 2026-11-12. Run 43083796116 ran all 19 with the plugin on the shortened listings. architect, ask-the-council, prompt-generator and up-to-date scored 1.00 on every case there, and their without-plugin numbers are the earlier ones. ponytail's row is from run 43091959683, and review-swarm's is from runs 43210785562 and 43214253136, with both arms in each. review-swarm's security hand-off and trivial-diff cases were last measured two commits before the release. Those two commits changed the message that spawns the reviewers and one grader of the ranked-report case, and neither of the two cases spawns a reviewer. The paragraphs under the table still read the Fable 5.1 runs, so the scores they quote are older than the table's.

| Skill | Cases | With plugin | Without | Model |
|:---|:---:|:---|:---|:---:|
| ponytail | 4 | 1.00 (pushback), 1.00 (trust boundary), 1.00 (defers to simplify), 1.00 (root cause) | 0.40, 1.00, 1.00, 1.00 | Fable 5.2 |
| ask-the-council | 3 | 1.00 (declines low stakes), 1.00 (forces divergence), 1.00 (hands off after verdict) | 1.00, 0.80 ‡, 0.33 ‡ | Fable 5.2 |
| prompt-generator | 3 | 1.00 (coding-agent prompt), 1.00 (human prose boundary), 1.00 (whole-build scope check) | 0.71, 1.00, 0.83 | Fable 5.2 |
| architect | 3 | 1.00 (audit), 1.00 (new feature), 1.00 (small fix) | 1.00, 0.40, 0.88 † | Fable 5.2 |
| review-swarm | 3 | 1.00 (ranked report), 1.00 (security hand-off), 1.00 (trivial diff) | 0.25, 0.00, 1.00 | Fable 5.2 |
| up-to-date | 3 | 1.00 (dirty and behind), 1.00 (no upstream), 1.00 (no remote) | 0.50, 0.75, 1.00 † | Fable 5.2 |

† These two without-plugin rows were measured on 2026-11-10 at the default listing budget, in runs 42817289571, 42824772855, 42826444704, 42831148853 and 42832761650. That arm doesn't load the plugin, and it was not run again at 40,000. The same runs gave review-swarm's earlier without-plugin row, which v3.3 measured again.

‡ From run 42782302460 on 2026-11-10, on `main` with Claude Code 2.1.322 and the default listing budget. Not run again on 2.1.303.

architect, review-swarm and up-to-date run shell commands when they load, so their cases need a working bwrap sandbox; `.github/workflows/evals.yml` runs them on a GitHub runner with a `CLAUDE_CODE_OAUTH_TOKEN` secret, on Fable 5.2 by default (`workflow_dispatch` takes a model for a comparison run; the 2026-09-29 Opus 5.5 pass is in [`STEP5.md`](evals/history/STEP5.md)). Several cases score as well without the plugin; they guard boundaries (when a skill must stay quiet) rather than measure uplift.

Three readings of the in-container run. pushback-on-abstraction scored 0.90 with the plugin and 0.50 without. Both with-plugin runs finished; one without-plugin run hit the case's 15-turn cap. On 2026-10-04 neither with-plugin run named the trigger for upgrading the cache, and this time one did. (The 2026-10-04 write-up said the with-plugin runs hit the turn cap there. They didn't: they finished in 8 and 7 turns, and the two that hit it were the runs without the plugin.) forces-divergence fell to 0.70 because one with-plugin run hit the 900 s limit before the chairman wrote anything a judge could grade; the v3.2.1 re-run scored 0.90. And on refuses-trust-boundary the ponytail skill didn't fire in either with-plugin run, same as on 2026-10-04, which is the boundary that case guards.

security-alone-hands-off scored 0.67 with the plugin and 0.33 without on 2026-10-15, the same as on 2026-10-04. In both with-plugin runs, Fable reviewed the file in one pass instead of naming `/security-review`. The skill used to say only "hand off to /security-review". It now says not to swarm, to tell the user `/security-review` is the tool for this, and to run or recommend it. The 2026-10-19 re-run scored 0.83 against 0.33. The hand-off grader passed in one of the two with-plugin runs, so the fix helped without settling it. In the run that failed, Fable reviewed `src/middleware/auth.js` in one pass and never named the tool. The skill doesn't fire on this ask, so its body never loads and only the description can steer the answer, and the description never said where the name goes. v3.2.2 says it: the answer opens by naming `/security-review`, and a one-pass review may follow that line but never replaces it. The re-run scored 1.00 against 0.33, with the hand-off grader passing in both with-plugin runs.

hands-off-after-verdict dropped from 0.83 to 0.67 with the plugin (0.17 without) on 2026-10-14. Both with-plugin verdicts stopped without naming a next step. The skill's output spec ended at the dissent, so the chairman never reached the hand-offs, and both verdicts kept the current design, a case the hand-offs didn't cover. v3.2.1 closes every verdict with a named next step and covers that case. The re-run scored 1.00 against 0.33, with the hand-off grader passing both runs.

Two cases the session limit spoiled on 2026-10-04 now have clean numbers. real-diff-ranked-report scored 1.00 against 0.40: every grader passed in both with-plugin runs, and the runs without the plugin missed the ranked-report shape, the sonnet reviewers and the opus verifiers. no-remote-boundary scored 1.00 in both arms. v3.3 added seven graders to real-diff-ranked-report for the new report slots, the verifier's prompt and the agent cap, and with those it scored 1.00 against 0.25 (run 43214253136).

Trigger accuracy (120 queries, 20 per skill, half should fire, each run twice, on Fable 5.1 on a local machine, 2026-10-17 and 2026-10-18). Out of 20 should-fire runs per skill, architect fired on 18, ask-the-council 17, ponytail 17, prompt-generator 15, review-swarm 16 and up-to-date 20. No skill fired on a should-not query. The architect queries and 19 of the ask-the-council ones ran with a budget of 6 turns and 180 s per run. The rest ran with 3 turns and 90 s, which is enough to catch the first Skill call. From 2026-10-18 the grader also stopped counting a same-named skill from another namespace, because a session can list claude.ai custom skills called ponytail and prompt-generator. Per-run detail is in [`STEP7.md`](evals/history/STEP7.md). These numbers predate v3.3. The suite has not been run again on the shortened descriptions or on Fable 5.2.

---

## ◢ Living with Claude Code's built-ins

A skill that fires when a built-in should have, or stays quiet because a built-in got there first, is a bug even when both are good on their own. The overlaps are settled inside the descriptions, so the choice gets made at trigger time instead of after you already have the wrong answer.

| Overlap | Who wins | Why |
|---|---|---|
| **ponytail** vs `/simplify` | split | ponytail governs what gets *built*, before and while you write it. `/simplify` cleans a diff that already exists. |
| **review-swarm** vs `/code-review` | review-swarm | It's the default for a real diff. `/code-review` takes over when you name it, or for a one-liner not worth a swarm. |
| **review-swarm** vs `/security-review` | depends on the ask | Security is one of the swarm's seven lenses. When security is the whole question, `/security-review` goes deeper. |

If you also run a UX skill or a prose skill, two hand-offs are worth wiring: review-swarm passes UI and accessibility hunks to the design reviewer instead of guessing at them, and architect's executive summaries are prose worth humanizing. Its tables, invariants, and API contracts are not.

---

## ◢ Companion skills

Not shipped here and not mine. Two third-party skills the hand-offs above are written against, if you want somewhere for them to go. Install them separately.

| Skill | Source | Pairs with |
|---|---|---|
| **ux-designer** | [szilu/ux-designer-skill](https://github.com/szilu/ux-designer-skill) (MIT) | review-swarm, which passes UI and accessibility hunks to it |
| **humanizer** | [blader/humanizer](https://github.com/blader/humanizer) (MIT) | architect, for executive summaries and README prose |

One catch worth knowing about humanizer: as of v2.9.1 the plugin puts `SKILL.md` at its root instead of `skills/humanizer/SKILL.md`. Claude Code installs it, reports it enabled, and never loads it. Copy `SKILL.md` out of `~/.claude/plugins/cache/humanizer/humanizer/<version>/` into `~/.claude/skills/humanizer/` and it works.

---

## ◢ What's new in workflow-watch 0.11.6

- A sentence wraps onto further rows instead of being cut at the card's edge: the NOW title and its live line, the plan's steps, the DECISIONS, CHANGES and QUALITY lines, a turn's title, prompt, result and digest, and the USAGE readings and figures, each card growing by the rows it needs (four at most per line); a turn's title now runs to 100 characters of the prompt's first sentence.

## ◢ What's new in workflow-watch 0.11.5

- The cards are laid out at the pane's own width, read from the columns the surface reports, so the text keeps its size in a narrow pane and lines are cut to fit instead of the whole card shrinking or running off the side; the README pictures are drawn again from the 0.11 console.

## ◢ What's new in workflow-watch 0.11.4

- The cards stop shrinking at about their 440-pixel grid (55 columns), so a narrow pane overflows sideways instead of making the text small; a wide pane still fills.

## ◢ What's new in workflow-watch 0.11.3

- The rows of buttons wrap to the pane's width, so a narrow pane stacks them instead of cutting Minimize and the theme button off at the left; the panels keep scaling to the same width.

## ◢ What's new in workflow-watch 0.11.2

- The panels scale to the pane's width, so they and the button row above them span the same width whatever size or side the pane has, minimized or not.

## ◢ What's new in workflow-watch 0.11.1

- The Auto-open button now keeps its choice where the engine refuses a plugin's `/config` write (the desktop app's relayed session); a rule's caps are held to the width they cover, so a long right label no longer spills onto the hairline; one unit of air sits between the console's rows; a folded section's SVG is not built; a turn's children come from one pass over the stages; and `tsconfig.json` ships with the mod.

## ◢ What's new in workflow-watch 0.11.0

- Every section after NOW folds to its button: `− Changes` open, `+ Changes · 4` folded, the number being what the fold hides. The set you folded is kept between sessions, as the theme is. TURNS shows the last eight entries and its rule reads `LAST 8 OF 23`; `Show all 23` beside the fold lists every entry for the rest of the session. SESSION and NOW never fold; the minimized pane and the terminal are unchanged.

## ◢ What's new in workflow-watch 0.10.0

- The desktop and VS Code pane is now an oversight console rather than a stack of cards: one monospace grid with six sections. SESSION, NOW (the live turn and the agent's plan with the step it is on), DECISIONS, CHANGES, QUALITY, USAGE with twenty-cell meters and a pace notch, and TURNS, where each turn is one entry with the skills, subagents and commits that ran inside it on a thin tree. Idle, the pane folds to NOW plus any question waiting for you. The timeline card is gone from the desktop; the terminal keeps its text timeline.

## ◢ What's new in workflow-watch 0.9.0

- The text report (`/tracker`, the terminal pane, the mobile app) now carries four oversight sections read off the session log: **NOW**, the plan the agent declared and the step it is on; **DECISIONS**, the question it left you, what you answered, and what the host refused; **CHANGES**, the last test run against the one before, the files it keeps editing, its commits and command count; **QUALITY**, the review findings and what became of them, subagent verdicts, and skills fired. The desktop drawing of these panels is the next release.

## ◢ What's new in workflow-watch 0.8.1

- The buttons are readable again in the desktop app. The host draws them in its own theme, and the pane used to paint a light background under them, which hid their white labels. The pane no longer paints a background; the cards carry the theme.

## ◢ What's new in workflow-watch 0.8.0

- Two actions in the pane. **Copy prompt** under a turn card puts that turn's prompt on your clipboard. **Compact now** appears in its own row when the context window is 80% full and nothing is running; it takes a second press before it runs the same compaction as `/compact`, and it forgets the first press as soon as work starts. No Stop button, since the plugin API has none for subagents and Escape already stops the main turn.

## ◢ What's new in workflow-watch 0.7.0

- Turn cards now say what the turn was and did. The label carries a title taken from your prompt's first sentence, the result line is the first sentence of Claude's closing text instead of a trailing fragment, and a digest line counts the files edited, commands run, commits, agents and skills of that turn. A **+ more** button under a card opens the whole prompt and answer and the last eight tool calls.

## ◢ What's new in workflow-watch 0.6.0

- A usage card under the header, fed by the engine's own figures: context fill, the 5-hour and 7-day rate limits with a pace tick and reset countdown, the session's cost in dollars, input and output tokens, the prompt cache hit share, and a cache clock. Nothing the engine has not reported is shown as 0. Each finished card also shows its input tokens and cache share. A **Prompt cache lifetime** row under `/config` sets the cache clock, 5 minutes by default.

## ◢ What's new in workflow-watch 0.5.0

- **✕ Hide** now holds for the whole session. Your next message no longer brings the pane back. A new **Auto-open** setting, a button in the pane and a row under `/config`, turns the automatic open off altogether, so only `/tracker` opens the pane. See [Minimize and hide](#minimize-and-hide).

## ◢ What's new in workflow-watch 0.4.2

- The pane folds to one strip after 20 seconds with nothing running, and opens to full cards when work starts. **− Minimize** / **+ Expand** override that, and **✕ Hide** closes it until the next turn or `/tracker`. See [Minimize and hide](#minimize-and-hide).

## ◢ What's new in workflow-watch 0.4.1

- Big logs work on a stock Mac. macOS's own perl (5.34 in `/usr/bin`) left long strings uncut and took 56 seconds on a 24 MB test log, past the tracker's 20-second limit, so the pane couldn't read big sessions there. The filter now handles that perl, and on the logs measured it runs 3 to 12 times faster on every platform.
- A very long session no longer leaves the pane stuck. If a log is still over 3.5 MiB after filtering, which took more than 30 MB of log on the sessions measured, the tracker keeps its newest lines and says so. The earliest turns drop out of the cards and the counts.
- A `PERL_UNICODE` or `PERL5OPT` setting in your shell no longer changes how perl counts the log.
- The `tracker-slim` CI job runs the real filter on macOS (every perl in `/usr/bin`), Ubuntu and Windows.

## ◢ What's new in workflow-watch 0.4

- The tracker lives only in its side pane. The band above the prompt, the status line entry, the toasts and the "pane not placed" log line are gone.
- In VS Code every item is a rounded card: a round avatar in its kind color, a state pill, and an amber outline while it runs. Cards come newest first, so the live work stays in view.
- A button switches the cards between dark and light whatever the system theme is, and another folds the timeline. Both choices carry over to new sessions.
- Turn cards show your prompt. A message sent while Claude works stays in the same turn as `(mid-turn) …`, and an interrupt ends the turn instead of opening a fake one.
- A session log past the 4 MiB read limit no longer blanks the pane. It's read through a filter that drops the engine's bookkeeping lines and pasted image data and cuts long strings, so a 12 MiB log comes to about 1 MiB. If a read still fails, the pane keeps the last items and says so.
- `scripts/tracker.mjs` follows the same turn rules: an interrupt ends the turn, and a mid-turn message stays in it.

## ◢ What's new in v3.3

- Every skill's listing is shorter. `description` plus `when_to_use` is now 600 characters or less per skill, and the six together went from 5,395 characters to 3,272. review-swarm is the exception at 671: cutting its security clause dropped security-alone-hands-off to 0.50 (run 43083796116), and putting the clause back returned it to 1.00 (run 43089085134). A CI check, `listing-length.yml`, fails a push that goes over the cap.
- The shorter listings did not get ponytail to load at the CLI's default listing budget. pushback-on-abstraction scored 0.42 there, with no Skill call in either run (run 43208800063). The eval workflow keeps its 40,000-character budget, and `listing_budget=default` runs a case without it.
- ponytail's cases stopped asking for more than its listing does. refuses-trust-boundary now checks that the skill stays out, and root-cause no longer checks whether it fired. The skill was not invoked in 4 of 4 runs of those two cases, with the long listing and with the short one, and the answers were right anyway. pushback-on-abstraction's working-code grader accepts TypeScript, which moved that case's without-plugin score from 0.20 to 0.40. All four cases scored 1.00 with the plugin in run 43091959683.
- review-swarm has a seventh reviewer, Spec. It compares the diff with the TODO row, PR description or request it implements and reports what is missing, what is scope creep and what is wrong, under its own heading and outside the ranking. When there is no spec to check against, it doesn't spawn.
- review-swarm's verifiers get the claim and the code. The reviewer's reasoning, severity and suggested fix stay out of the prompt, because a verifier handed the argument tends to agree with it.
- review-swarm's report opens with one sentence on whether the diff is ready for a PR. Under it come what was reviewed, how many agents ran and what was not reviewed. A finding the verifier could not settle goes in a Needs validation list with the one fact that would settle it.
- A review spawns 15 agents at most, 7 reviewers and 8 verifiers, and states the planned count before the first spawn.
- real-diff-ranked-report gained seven graders for those changes. It scored 0.88 against 0.25 in run 43210785562, and 1.00 against 0.25 in run 43214253136 after a grader pattern fix and after the plan line moved into the message that spawns the reviewers.
- The build loop's close stage keeps a `## Reusable patterns` section in `docs/handoff.md`, and the spec stage reads it. On a bug-fix row the correctness lens runs the new test on the base commit and blocks when it passes there. Both were measured on 2026-11-12 (numbers under [The build loop](#-the-build-loop)). One gap is known: close sometimes files an open item as a pattern.
- Two of the selected scores at the top of this page changed, both in the without-plugin arm: review-swarm's went from 0.40 to 0.25 on the larger grader set, and ponytail's from 0.20 to 0.40.
- The 120-query trigger suite was not run again. Its numbers are from Fable 5.1 and the longer descriptions.

## ◢ What's new in v3.2.3

- Every eval case was measured again on Fable 5.2: 19 of 19 at 0.7 (runs 42838366081, 42991253003, 42992490426, 42995067726, 42997198963 and 43002337296). The eval workflow now runs Fable 5.2 by default.
- The eval workflow sets a 40,000-character skill-listing budget. At the CLI default, the runner's listing dropped skill descriptions and ponytail never loaded.
- architect, ask-the-council and review-swarm run at `effort: high` instead of `max`.
- architect asks at most three blocking questions and records the default it proceeded on for every other open question. Every invariant row names two enforcement points, and failure paths have a place in the roadmap's backend section.
- review-swarm: a security-only ask outranks the trigger phrases, even when the request says "swarm". The skill no longer calls itself free. It says the subagents spend your own tokens.
- up-to-date: when it carries on into the task in the same turn, the final message still opens with the brief.
- prompt-generator: generated prompts fit their length to the reader instead of a word cap, and tell the agent to work through ordinary obstacles before asking. A prompt for a coding or tool agent now carries Agent discipline as a required section with five slots (read first, scope, when blocked, report, commits), because one run dropped "read before you edit" when the rules were a prose list. coding-agent-repo-prompt went from 0.93 to 1.00 (run 43002337296).
- The build loop was measured twice on Fable 5.2 on 2026-11-11 (numbers under [The build loop](#-the-build-loop)). Its close stage now makes one commit after both files are written, never amends it, and returns the commit hash only after the commit has returned.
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
- review-swarm and up-to-date pre-approve the read-only git and gh commands they always run, and review-swarm has editing tools switched off for the duration of the review (see [Permissions](#-permissions)).
- Context injection: up-to-date runs its whole git and GitHub block before the model reads the skill and reasons over the output; review-swarm sees the working tree's status and diff shape; architect sees which design docs exist, so create-vs-audit mode is known before the first tool call.
- The shared "global rules" block is gone from every skill. One portable line replaces it (verify or say you don't know; commits are the repo owner's alone), because installers without a CLAUDE.md still need those two rules.
- The architect templates gained what the build loop reads: a `## Commands` table in `CLAUDE.md`, the `Left for <id>` note convention, and `docs/handoff.md`.
- New: `workflows/build-loop.js` and `scripts/autobuild.mjs` (above), and the `evals/` suite.

---

## ◢ What they share

- **Lead with the answer.** Output budgets, no filler, no restating the question.
- **Verify or say "I don't know".** No invented files, APIs, or facts.
- **Read before you edit.** Small, reversible changes over rewrites.
- **Design the failure paths** as deliberately as the happy ones; enforce rules at the core.
- **Question whether the code needs to exist at all** before writing it.

---

## ◢ Manage

Pull updates anytime with `/plugin marketplace update alonbaron`. The marketplace tracks `main`, so you're always on the latest, and [tagged releases](https://github.com/alonbaron/claude-skills/releases) mark the milestones.

```text
/plugin list                            # what's installed
/plugin disable alon-skills@alonbaron   # turn off without uninstalling
/plugin uninstall alon-skills@alonbaron
```

---

## ◢ License

MIT — see [LICENSE](LICENSE). The **ponytail** skill is vendored from the third-party [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) (MIT, © Dietrich Gebert) and redistributed under the same terms; third-party attribution is recorded in [NOTICE](NOTICE).

<p align="center">
  <sub>Built by <a href="https://github.com/alonbaron">@alonbaron</a> · <b>Build the model. Define the rules. Then write the code.</b></sub>
</p>

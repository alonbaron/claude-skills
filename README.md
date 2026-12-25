<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/hero.svg">
    <source media="(prefers-color-scheme: light)" srcset="./assets/hero-light.svg">
    <img alt="alon-skills v3.5.0: seven Claude Code skills and a build loop, 31 of 31 eval cases passing, one selected case per skill scored with and without the plugin" src="./assets/hero.svg" width="900">
  </picture>
</p>

<p align="center">
  <b>Seven Claude Code skills and a build loop, measured with and without the plugin.</b>
</p>

<p align="center">
  <img alt="Claude Code plugin marketplace" src="https://img.shields.io/badge/Claude_Code-1_plugin-125190?style=flat-square&labelColor=0E1024">&nbsp;
  <img alt="7 skills + 1 workflow" src="https://img.shields.io/badge/skills-7_+_1_workflow-4174A6?style=flat-square&labelColor=0E1024">&nbsp;
  <img alt="alon-skills v3.5.0" src="https://img.shields.io/badge/alon--skills-v3.5.0-125190?style=flat-square&labelColor=0E1024">&nbsp;
  <a href="#-evals"><img alt="evals: 31/31 passing" src="https://img.shields.io/badge/evals-31%2F31_passing-067647?style=flat-square&labelColor=0E1024"></a>&nbsp;
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-067647?style=flat-square&labelColor=0E1024">&nbsp;
  <a href="https://github.com/alonbaron"><img alt="by alonbaron" src="https://img.shields.io/badge/by-alonbaron-125190?style=flat-square&labelColor=0E1024&logo=github&logoColor=white"></a>
</p>

---

## ◢ Install

```text
/plugin marketplace add alonbaron/claude-skills
/plugin install alon-skills@alonbaron
```

Works in the Claude Code CLI and the VS Code extension. Tested on macOS and Windows.

---

## ◢ Measured with and without the plugin

The [`claude plugin eval`](https://code.claude.com/docs/en/plugin-evals) suite has 31 behavioral cases, built to run with the plugin and without it. With the plugin all 31 pass at the 0.7 threshold on Fable 5.2, each in its latest run. The scores below are one selected case per skill, not an average:

| One selected case per skill | With the plugin | Without |
|:---|:---:|:---:|
| A real diff with an N+1 query goes to **review-swarm**: parallel reviewers, verifiers, ranked report | **1.00** | 0.25 |
| Someone asks for a pluggable-backend cache interface with one caller; **ponytail** ships the simple version | **1.00** | 0.40 |
| A decision that should end by handing the build to another skill: **ask-the-council** | **1.00** | 0.33 |
| A feature spec from scratch: **architect** asks the few questions that matter and right-sizes the docs | **1.00** | 0.40 |
| A branch that was never pushed: **up-to-date** says so and compares against `main` instead of faking a sync | **1.00** | 0.75 |
| A small build-loop row to hand to a coding agent: **prompt-generator** opens with the goal and its proof | **1.00** | 0.31 |
| A log of failures where one repeats: **improve** picks it, writes a failing test first, then fixes the cause | **1.00** | 0.17 |

Across 120 trigger prompts, measured on Fable 5.1 before v3.3 shortened the descriptions and before improve existed, each of the other six skills fired on 75 to 100% of the runs meant for it and never on the ones meant for another skill. Full table and method under [Evals](#-evals).

---

## ◢ The skills

`alon-skills` holds seven skills and one unattended build loop, tuned to one consistent working style: model-first, failure-path-aware, YAGNI.

| Skill | Invoke | What it does |
|:---|:---:|:---|
| **architect** | `/alon-skills:architect` | Design docs *before* code — domain model + invariants → failure-path design → API contracts → a sequenced workstream. It also writes the project's verify skill and short product, design and security principles. `architect audit` checks existing docs against the code. |
| **review-swarm** | `/alon-skills:review-swarm` | Seven parallel specialist reviewers on Sonnet (six when there is no spec to check the diff against) → Opus verifiers that try to refute each finding → a ranked, `file:line` report. 15 agents at most. Never edits. |
| **ask-the-council** | `/alon-skills:ask-the-council` | Four (or six) Opus advisors forced to disagree, then a Chairman in the main thread who **commits** to one recommendation with the tradeoff named. If a quick local test settles the question, it runs that instead of seating anyone. |
| **prompt-generator** | `/alon-skills:prompt-generator` | Vague ask → rigorous prompt. Anti-hallucination, anti-tokenmaxing, strict agent rules baked into the prompt itself. |
| **up-to-date** | `/alon-skills:up-to-date` | Preflight repo sync + situational brief before you start, including red CI on the default branch and `TODO_WORKFLOW.md` rows that disagree with their PRs. Read-only by default — never touches a dirty tree without your OK. |
| **ponytail** | `/alon-skills:ponytail` | Lazy-senior-dev mode: the simplest thing that actually works. *(Vendored from [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail), MIT. Not mine; see License.)* |
| **improve** | `/alon-skills:improve` | Takes one problem that hit two different tasks or sessions, reproduces it with a new failing case, makes the smallest fix, proves it on both commits and opens a PR. Finding nothing is a normal result. It never merges and can't change an existing eval, grader or test. |

The short form (`/architect`) works too, unless a skill of your own has the same name: then yours runs.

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
| improve | "run improve", "fix what keeps going wrong", learning from past failures | a bug you describe; a failure seen once; reviewing a diff |

---

## ◢ The build loop

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/build-loop.svg">
    <source media="(prefers-color-scheme: light)" srcset="./assets/build-loop-light.svg">
    <img alt="The build loop: plan, scout, spec, research, build and measure, then refute, merge, arbiter and fix rounds, then verify and close. Below it, /improve takes a failure that repeated, reproduces it, fixes it, proves the fix and opens a PR; once merged, the next run starts from the result." src="./assets/build-loop.svg" width="100%">
  </picture>
</p>

Light rows (templates, seed data, copy, docs, small fixes) run on cheaper profiles; see [docs/task-profiles.md](docs/task-profiles.md).

Each row runs on one of two flows: light (one build session, the affected tests, CI as the gate, one review per batch) or loop (the full pipeline below). A row says which with a marker in its Task cell, such as `(flow: light - small, follows the V12 template pattern)`. `node <plugin-root>/scripts/flow.mjs label --phase <X> --write` writes the markers from a set of rules, and you flip one by editing it. A light row that fails CI twice, or whose batch review leaves a blocking finding open, is moved to the loop. See the [flow picker](docs/task-profiles.md#flow-picker).

`/alon-skills:build-loop` builds `TODO_WORKFLOW.md` rows one at a time without supervision, in any repo that carries the architect doc set. Each stage is a fresh subagent with an empty context; state between runs lives in the repo, never in chat. Fable 5.2 decides what done means and who wins a dispute (and picks the row under an explicit `engine` profile), Opus 5.5 builds engine and mechanical rows, reviews and repairs, Sonnet 5.5 picks the row by default, builds docs and fix rows and runs the breadth lenses, Haiku 5.5 searches and counts. Stages name model aliases, so each follows the newest model of its tier.

| Stage | Model | Reads | Writes | Returns | Stops the loop when |
|---|---|---|---|---|---|
| plan | sonnet, low under the default `profile: "auto"`; an explicit profile plans on its own tier (`engine`: fable, high) | `TODO_WORKFLOW.md`, git status/branch/log, the `## Commands` table in `CLAUDE.md`, a stale row's branch and its tracked `.build-loop/<id>.json` (or its `Build-Loop-Stage` commit trailers) | TODO row → `[IN PROGRESS]` and `.build-loop/<id>.json` in one commit (pushed when origin exists and `pushEachStage` is on), the branch | taskId, taskRow, flowLabel, branch, baseCommit, docsToRead, leftForThisTask, commands, resuming, completedStages, artifacts, storedProfile, escalated, pushError, stopReason, staleBlocked | dirty tree; `TODO_WORKFLOW.md` or `SOURCE_OF_TRUTH.md` missing; no `## Commands` table and no single root manifest; no eligible row (names the first two rejected); a stale `[IN PROGRESS]` row it cannot safely resume (closed `[BLOCKED]` for a human) |
| scout | haiku, low | grep/glob excerpts, doc headings | nothing | files with scope, tests, docSections, notes | returns nothing → row back to `[ ]` with a note |
| spec | fable, medium | the doc sections the row names, SoT sections, the scout's locations (it does not explore the repo again), existing `spec.md` when resuming, the `## Reusable patterns` section of `docs/handoff.md` | SoT → Roadmap → NN docs (committed when a fact changes), `.build-loop/<id>/spec.md` (8 sections, incl. acceptance criteria and unverified APIs) | specPath, docsChanged, unverifiedApis, verifyCommands, stopReason | a missing decision it refuses to guess → row back to `[ ]` with the decision named |
| research | sonnet, medium; skipped when unverifiedApis is empty | manifests, type definitions, context7 | `research.md` | researchPath, unverifiedRemaining | never |
| build | opus, medium; runs lint and the affected tests (`scripts/affected-tests.mjs`); no stage runs the full suite, which is CI's job | `spec.md`, `research.md`, the files the spec names | code + tests, micro-commits, `build.md` | ok, commits, testsPassed, lintPassed, deviations, blockedReason | blockedReason or not ok → `[BLOCKED]`; budget below the build-to-close tail (only when the session set a token target) |
| measure | haiku, low; independent of the builder | `git diff --stat` and `--name-only` base..HEAD | nothing | filesChanged, linesChanged, docsOnly, touchesTrustBoundary, trustPaths, languages | never (a missing result assumes a trust boundary, so the security lens runs) |
| refute | correctness + acceptance on sonnet (on a bug-fix row, correctness also runs the new test on the base commit in a throwaway worktree, and a test that passes there is a blocking finding); invariants on opus; security on sonnet only when a trust-boundary path changed; adversary on sonnet round 1 only, skipped under 30 changed lines or docs-only, and run after the other lenses so its test file never races their test runs (writes one breaking test, keeps it uncommitted only if it fails); critic on opus round 1 only (spec vs the TODO row) | `spec.md`, `build.md`, the diff, the SoT invariants, the commands | nothing except the adversary's test file | per lens: verdict, testsRan, blocking, advisory; correctness also returns baseCheck | all lenses return nothing → `[BLOCKED]` |
| merge (script) | — | the lens votes | — | a cited `file:line` finding always blocks; an uncited `fail` counts as a vote and blocks only when two or more lenses agree; rounds 2+ run correctness, acceptance, invariants plus any lens that blocked the round before | — |
| arbiter | fable; only when a finding the fixer disputed comes back | the finding, the dispute, the diff | nothing | upheld or dismissed per finding, with a reason | never |
| fix | opus, high; at most `maxFixRounds` (default 2) | the blocking findings, `spec.md` | fixes + tests, commits (adopts the adversary's test) | fixed, notFixed (key + reason), commits | blocking findings still standing after the last round → `[BLOCKED]` |
| verify | sonnet, medium, in every profile; skipped when the repo has no `.claude/skills/verify/SKILL.md`, or when only docs or tests changed, no fix round ran and the row was not resumed | that skill, the TODO row, the diff | nothing | verdict, ran, failures, skipped | anything but a pass → `[BLOCKED] verify failed: …`, state kept for resume |
| close | sonnet, low; the writer of the TODO row's outcome and of the `docs/handoff.md` log (plan sets the row in progress and, on a resumed blocked row, marks its old log entry superseded); runs on every exit after plan succeeded | `build.md`, `spec.md` §1 and §8, the outcome | the row's status and `Left for <id>: …` note, a newest-first `docs/handoff.md` entry, up to 3 new bullets in that file's `## Reusable patterns` section (12 at most; an open item goes to the `Left for` note instead, and a bullet a lens called stale is removed), one commit; deletes an adversary test nobody adopted | ok, commit | — |

The only stop that means "run again" is `reached maxTasks`. Everything else means a human should look at `TODO_WORKFLOW.md` and `docs/handoff.md`.

**In a session:**

```text
/alon-skills:build-loop            # up to 3 tasks
/alon-skills:build-loop 1          # one task
/alon-skills:build-loop 2.1        # that row
/alon-skills:build-loop {"maxTasks":1,"models":{"build":"sonnet"},"skipLenses":["adversary"]}
```

Args and defaults: `maxTasks` 3 · `task` null · `models` {} (per-stage overrides: plan, scout, spec, research, build, measure, refute, invariants, critic, arbiter, fix, verify, close) · `profile` "auto" (auto, engine, mechanical, docs or fix) · `rowProfiles` {} (per-row profile, beats `profile`; under `auto` a row's `(flow: ...)` marker picks its profile) · `usagePressure` null (set by the driver's usage gate: a row with no marker runs light, a loop row is not started) · `batchReview` true · `pushEachStage` true · `engineAlone` false · `dryRun` false · `maxFixRounds` 2 · `skipLenses` [] · `scratch` `.claude/scratch/build-loop`.

One thing to know about in-session runs (measured 2026-10-04, CLI 2.1.289): the Workflow harness hands every subagent the prompt that started the turn, verbatim and with priority over the script's text. Start the loop from a message that says to run it; a message such as "wait for my approval" reaches the planner, which obeys it and stops before opening a branch. The headless driver below is unaffected, since its prompt is the driver's own.

**Unattended, one fresh process per task:**

```text
node <plugin-root>/scripts/autobuild.mjs --tasks 5 [--task 2.1] [--profile auto|engine|mechanical|docs|fix] [--batch <n>] [--dry-run] [--repo <path>] [--config <path>] [--plugin-dir <path>] [--max-cost <usd>] [--max-minutes <n>] [--usage-cmd "<cmd>"] [--usage-log <file>]
```

The driver runs `claude -p` once per task (permission mode under [Permissions](#-permissions)), asks it to run the workflow with `maxTasks: 1`, parses the JSON it returns, and stops on anything but `reached maxTasks`, on a non-zero exit, or on a usage-limit reply. `--config` defaults to `<repo>/.claude/build-loop.json` and is merged into the workflow args, so per-repo model overrides live there. A lock file under `<repo>/.claude/scratch/build-loop/` stops two drivers from running on the same tree; the log is `autobuild.log` next to it. While a session runs, each stage is printed as it starts and finishes, from the rows the run ledger gains (below).

`--max-cost` and `--max-minutes` cap the whole run, every session together. Both end it with exit code 4 and a line that names the cap, such as `stopped: --max-cost $10 reached during session 3 ($10.42 reported in this run)`.

| Flag | Counts | How it stops |
|---|---|---|
| `--max-cost <usd>` | the cost each session reports, added up (API-equivalent dollars on a subscription) | Each session gets what is left as `--max-budget-usd`, so claude ends a session that crosses it. The driver starts no session once the total has reached the cap. |
| `--max-minutes <n>` | wall-clock time from the driver's start | The driver starts no session after the deadline. A session still running at the deadline is stopped (on Windows with `taskkill /T`, because the child process is the shell that runs the claude shim). |

`--usage-cmd` (or the environment variable `AUTOBUILD_USAGE_CMD`) turns on the usage gate: before each session the driver runs the command, reads the 5-hour window from its output, and starts the session only if the used percent plus the measured cost of the session's profile is at most 100. The cost is the median window delta of that profile's runs in the `--usage-log` file (or `AUTOBUILD_USAGE_LOG`). With no measured run at all, the gate goes by the reading alone and says that no measurement exists. Otherwise the run ends with exit code 3 and the reset time. Without a command the gate is off and one warning line says so. When a loop session doesn't fit the window but a light one does, the session starts with one row: a row with no flow marker runs light, and a row marked loop is not started. The details are under [the usage-window rule](docs/task-profiles.md#the-usage-window-rule).

A session that a cap cuts off leaves its row `[IN PROGRESS]`. The next run's planner resumes it when the tree is clean. If the cut left uncommitted changes, the next run stops on the dirty tree and waits for you. A cap that does not parse, such as `--max-cost ten`, ends the run before any session with exit code 2. So does one outside its range: `--max-cost` starts at 0.01 and `--max-minutes` stops at 35000, about 24 days, past which Node's timer would fire at once. A session that fails for a reason of its own is reported as that failure, with exit code 1, even when its cost crossed the cap. Ctrl+C stops the running session the same way a lapsed `--max-minutes` does, and then releases the lock.

**The run ledger:** every run of the driver writes `<repo>/.claude/scratch/build-loop/runs/<id>.jsonl`, one JSON object per line, appended as the run goes. The id is the run's start time and the driver's pid. A ledger that cannot be written never stops a build: the driver says so once and carries on without it.

| Row | Written | Holds |
|---|---|---|
| `run` | when the driver starts | id, repo, branch and the flags (`tasks`, `task`, `dryRun`, `maxCost`, `maxMinutes`) |
| `stage-start` | within 15 seconds of a stage starting | session number, stage, label, phase |
| `stage` | within 15 seconds of a stage ending | stage, model, effort, tokens (input, output, cache read, cache write), duration, tool calls, `measured`, what the stage returned, and an outcome: `ok`, `fail`, `disputed`, `empty`, `died` or `cut` |
| `session` | when claude exits | cost, turns, exit code, task, the reason, and an outcome: `ok`, `stopped`, `cap:max-cost`, `cap:max-minutes`, `limit`, `failed` or `interrupted` |
| `run-end` | when the driver exits | outcome, exit code, reason, the cost reported, how many sessions reported none, and `stagesWithoutCost` |

The `run-end` row is the `stopped: --max-...` line in a form a script can read. Its `reason` is that line and its `outcome` is `cap:max-cost` or `cap:max-minutes`. A stage that was running when its session ended gets the outcome `cut`. A stage whose transcript could not be read has `measured: false`, and its tokens, tool calls and duration are `null`, not zero. A session whose loop ended itself (no eligible row, a blocked build) is `stopped`, and its `reason` says which. Cost is what claude reports, and claude reports it once per session, so `usd` is `null` on every stage row. `report` still shows a `cost est` per stage: the session's cost split over its stages by tokens, an estimate (see [Cost per stage](docs/task-profiles.md#cost-per-stage)). A session stopped by `--max-minutes` reports no cost either: its `usd` is `null`, and `run-end` counts it in `sessionsWithoutCost` so that the total says what it is missing. A driver that runs each stage as its own process, such as [harness](https://github.com/alonbaron/harness), writes a cost on every stage row, and the session's cost is their sum. A stage that died or was cut reported none, so the `session` and `run-end` rows count those stages in `stagesWithoutCost`, and `ledger report` marks that run's cost with `+?`.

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

## ◢ The improve run

`/improve` starts `scripts/improve.mjs`. In a normal session the skill does nothing else, because the guard doesn't cover that session. The one exception is a rejected change you ask it to log. `run` needs Linux, macOS or WSL.

```text
node <plugin-root>/scripts/improve.mjs collect --from <repo the loop ran in>      # the repeated problems; free, no model
node <plugin-root>/scripts/improve.mjs run --from <repo> --max-cost 5 --eval-max-cost 20
```

1. **Collect**, with no model: build-loop stops and `[BLOCKED]` handoff entries of the `--from` repos, eval cases that still miss 0.7 on `eval-results`, failed runs on main, your own open misfire issues, and corrections you typed in two sessions. A problem counts when two different tasks or sessions hit it. If none did, no session starts.
2. **One session**, under the guard's `improve` stage, in a clone with no remote and no GitHub login in its environment. Commit 1 is the failing case, commit 2 the fix.
3. **Proof**, by the launcher: a new test runs 3 times on each commit, and the eval cases of every skill the fix touches run 3 times on each. The clone installs no packages, so a test that needs one stops the run without a verdict. A fix that doesn't hold becomes a row in `evals/rejected-changes.md`.
4. **A PR**, for you to merge. A fix that needs an existing test, a workflow or the guard changed is printed and saved as a patch instead, and the problem isn't taken again until it is seen again.

| Limit | Enforced by |
|---|---|
| No change to an existing eval, grader or test, a file that sets which tests run (`package.json`, `pom.xml`), a workflow, the guard or its own files | The guard while it works, the launcher on the diff, and the `improve-limits` check on the PR (`scripts/improve-limits.mjs` holds the rules for all three) |
| No push, tag, merge, `gh` or nested `claude` in the session, and no write outside its clone and the temp folder | The guard; the launcher pushes from a new folder made after the session and the tests have ended |
| A cost cap on the session and one on the evals | The launcher won't start without both |
| Nothing private in a PR | A PR cites dates and cause codes. The launcher refuses to publish an email address, a login token, the name of a `--from` repo, or words copied from a ledger, a handoff or a transcript: six in a row, or a whole message of four or five |

Transcripts are read on your PC only; `--no-transcripts` leaves them out, and `--no-pr` stops before anything is published. `ledger.mjs summary` prints the figures of a ledger that are safe to share. The session can still read login files under your home directory if it sets out to, so the limits rest on the guard, the diff checks and a ruleset on main that requires a PR and `improve-limits`.

**Measured 2026-12-24:** on a throwaway repo whose ledger held one row that failed five times and two rows that failed on the same parser bug, the run (Opus alias, Claude Code 2.1.355) took the parser bug, and its new test went from 0 of 3 to 3 of 3. The session cost $0.17. `gh` was a stand-in and no eval case was involved.

### Once a week

`scripts/improve-weekly.mjs` starts a run every 7 days on a Linux machine with no cron. A `SessionStart` hook calls it, so the run starts in the background with your first Claude session after the due time, not at a fixed hour.

- **Caps:** $5 for the session, $20 for evals, 4 hours in all. A run starts only with the 5-hour window under 50% and the week under 70%. If it can't read your usage, it doesn't start.
- **One attempt a week:** a run that fails or is stopped waits for the next week. A start the usage limits refuse is tried again at the next session.
- **Pause:** `touch ~/.claude/improve.paused`, and delete the file to resume. `improve-weekly.mjs stop` ends a run in progress, and `status` shows the last result and the next due time.
- **Setup:** the repos and the usage command go in `~/.claude/improve/config.json`, which stays on the machine. The script's header has the format. The hook command is `node <checkout>/scripts/improve-weekly.mjs hook`. Use a checkout that stays on main, because what it holds runs with your GitHub login.
- **Reporting:** the log stays on the machine. GitHub gets only a result code, sent to a workflow named `improve-heartbeat.yml`. Without that workflow, the code is kept and sent later.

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
| A write to `TODO_WORKFLOW.md` or `docs/handoff.md` outside plan and close | Write and Edit; in a shell, a redirect or a known writer (`sed -i`, `tee`, `rm`, `mv`, `cp`, `Set-Content`, `Out-File`, `git checkout -- <file>`) |
| A run of the repo's whole test suite | Maven `test`, `verify`, `package`, `install` without `-Dtest=`/`-Dit.test=` or `-DskipTests`; Gradle `test`, `check`, `build` without `--tests` or `-x test`; `npm test`, `npm run test` (pnpm, yarn, bun too); vitest, jest, pytest and `node --test` with no file argument or name filter; also behind a wrapper (`../scripts/test-lock.sh ./mvnw -B test`, `sg docker -c "…"`, `bash -c`). The refusal names the affected-tests command to run instead |

The plan stage is on the list because it sets the row to `[IN PROGRESS]` and, when it resumes a blocked row, marks that row's old handoff entry as superseded. The test-suite rule has one switch, `ALON_SKILLS_ALLOW_FULL_SUITE=1` in the environment of the claude process. It is for a person running a stage by hand; the loop never sets it, and a stage can't set it for itself.

| Question | Answer |
|---|---|
| Who it applies to | A build-loop stage, in a session or under the driver, and every tool call of a process started with `ALON_SKILLS_GUARD=1`, which `autobuild.mjs` sets. Other sessions are left alone: the architect skill writes `TODO_WORKFLOW.md`, and you delete your own branches. Set the variable yourself to get the git rules in a session of your own. |
| How it knows the stage | From the stage agent's own transcript, whose first line holds the stage prompt (`Stage: close.`). The hook input names the agent and the session transcript, and the agent's file sits under it. That layout is Claude Code internal, measured on CLI 2.1.328. |
| If that layout moves | An in-session run loses the guard. A driver run keeps the git rules and refuses every TODO and handoff write, so the plan stage, the first to edit the TODO row, fails where you can see it. |
| What a refusal looks like | Exit code 2 and one line on stderr, which Claude Code hands to the model: `alon-skills guard: blocked a force-push (--force). …` |
| What it lets through | Git aliases, `gh`, and a script that opens the file itself (`python -c`, `node -e`). `git reset` and `git branch -f` can still move main. It stops a stage that ignores a rule. A stage that sets out to get around it needs a sandbox: to run the loop in a microVM with one process per stage, see [harness](https://github.com/alonbaron/harness). |
| What it refuses out of caution | A `cd` or a `git switch -` and a commit in one command, when it cannot tell where the commit would land; the reason says to run them as two commands. A command longer than 100,000 characters. Under `ALON_SKILLS_GUARD=1`, a tool call whose hook input it cannot read. |
| What it costs | Claude Code starts `node` before every Bash, PowerShell, Write and Edit call in any session with the plugin on. Outside a stage the guard exits at once, about 40 ms a call on this machine. Without `node` on the PATH the hook command fails, and Claude Code blocks a call only on exit code 2, so the call goes ahead unguarded. |
| Shells | Bash and PowerShell command text, on Windows and Linux |
| Test | `node tests/enforce.test.mjs` attempts every row of the first table and each cap, with no Claude calls. The `enforce` workflow runs it on Ubuntu and Windows. |

---

## ◢ Watching a session or a run

The tracker follows any open session, not only Workflow runs, and shows everything that happens while an agent builds: main-thread turns (`TURN`), skills fired (`SKILL`), spawned subagents (`AGENT`, such as parallel review-swarm lenses and verifiers or council advisors), git commits (`COMMIT`), and Workflow stages (`STAGE`). `scripts/tracker.mjs` draws the feed as an HTML page, in run order: a header KPI strip, a **Timeline Waterfall** colored by model tier and outcome, and a card per item with metric pills (duration, tool calls, output tokens) and a fold that reveals the span bar, the tool call trail (`Bash`, `Read`, `Grep`, etc.) and the full output. Only running items start open. Two ways to get it:

- **`scripts/tracker.mjs`**, from any shell: `node <plugin-root>/scripts/tracker.mjs [--session <id> | --run <dir|wf_id>] [--out tracker.html] [--png tracker.png] [--watch]`. With no flags it picks the newest Claude Code session (CLI or VS Code extension) under `~/.claude/projects/<project>/`. `--session <id>` (or an id prefix) renders that session's full activity feed: `<session>.jsonl`, `<session>/subagents/agent-*` and any `workflows/<run>/journal.jsonl`. `--run` renders a single workflow run, by directory or by its `wf_…` name. `--ledger [path]` draws a run of `autobuild.mjs` from its ledger instead of its journal: a ledger file, or the newest ledger of a repo (the one in the current directory when no path is given). With no flags, in a repo where a driver run is still going, the tracker draws that run. Otherwise it draws the repo's newest ledger when that is newer than every session. Only `<repo>/.claude/scratch/build-loop/runs` is looked at, never some other `.jsonl` in the current directory. A ledger with no `run-end` row whose driver is gone is over, and the stage it left open is drawn as stopped. `--png` adds a screenshot via Playwright (`--playwright <path>` when not in default module resolution). `--watch` re-renders every five seconds, until the last stage ends for a workflow run, until the run ends for a ledger, or until Ctrl+C for a session.
- **In VS Code** (the Claude Code extension): run `node scripts/tracker.mjs --watch` in the integrated terminal and open `tracker.html` with **Simple Browser** or **Live Preview**. With `--watch` the page reloads itself every five seconds and keeps your scroll position and open folds.

---

## ◢ Evals

`evals/` is a [`claude plugin eval`](https://code.claude.com/docs/en/plugin-evals) suite: 31 behavioral cases (improve has six, ask-the-council and up-to-date have five each, architect, ponytail and prompt-generator four, review-swarm three), most with a grader on whether the skill fired, a PASS/FAIL rubric on the result, and a process grader wherever the behavior is a tool fact (which model a subagent was spawned with, that no file was edited). Fixtures are real git repos built by `fixture.sh` scaffolds.

```text
claude plugin eval <absolute path to this repo> --runs 2 -j 4 --allow-tools Write Edit --scaffold --model claude-fable-5-2 --judge-model sonnet --no-publish --trust-plugin --threshold 0.7 --json
```

The suite had 19 cases until v3.4. Every one was measured again for v3.2 on Fable 5.1 on the GitHub runner, 2026-10-14 and 2026-10-15. ponytail, ask-the-council and prompt-generator ran in run 38520925302 ($34.03 API-equivalent, 9 of 10 at 0.7). architect, review-swarm and up-to-date took three runs ($57.10 together, 8 of 9 at 0.7): 38523993370 hit the plan's session limit, and the eight cases it spoiled were run again in 38690586571 and 38727606834. v3.2.1 changed two skills and re-measured them on 2026-10-19: review-swarm's security hand-off in 39206713941 ($7.18), and all three ask-the-council cases in 39207379482 ($24.76). v3.2.2 changed review-swarm's description again and re-ran all three of its cases on 2026-10-19, since the description steers triggering on every one: 39210606875 ($19.05) measured the security hand-off and the trivial diff, and 39245286149 ($22.14) re-ran the ranked report after the first run hit the plan's session limit on it. The other four skills did not change in v3.2.1 or v3.2.2. Each run's summary is on the `eval-results` branch under `results/<run id>.txt`. Details in `evals/README.md`, per-case history in [`evals/history/STEP7.md`](evals/history/STEP7.md); the 2026-10-04 numbers are in [`STEP5.md`](evals/history/STEP5.md) and [`STEP6.md`](evals/history/STEP6.md).

The table is the Fable 5.2 measurement, taken on the GitHub runner with Claude Code 2.1.303. With the plugin all 31 cases pass at 0.7. That is each case's latest score, not one pass over the whole suite: architect, ask-the-council, improve, prompt-generator and up-to-date were measured on 2026-12-24, each on its own branch before the merge (the footnotes name the runs), and ponytail and review-swarm in November. The rest of this paragraph is about the November runs, when the suite had 19 cases. The suite runs with a 40,000-character skill-listing budget (`listing_budget` in `evals.yml`). At the CLI default, 1% of the runner model's 200k context, the listing dropped skill descriptions and ponytail never loaded. The with-plugin scores come from runs 42838366081 (ponytail), 42991253003 (declines-low-stakes, and prompt-generator's without-plugin scores), 43002337296 (prompt-generator, run again after its Agent discipline change), 42997198963 (the other two ask-the-council cases), 42992490426 (architect, review-swarm, up-to-date) and 42995067726 (architect's new-feature case, run again because a judge call errored). v3.3 shortened every skill's listing and changed review-swarm, so the cases ran again on 2026-11-11 and 2026-11-12. Run 43083796116 ran all 19 of them with the plugin on the shortened listings. architect, ask-the-council, prompt-generator and up-to-date scored 1.00 on every case there, and their without-plugin numbers are the earlier ones. ponytail's row is from run 43091959683, and review-swarm's is from runs 43210785562 and 43214253136, with both arms in each. review-swarm's security hand-off and trivial-diff cases were last measured two commits before the release. Those two commits changed the message that spawns the reviewers and one grader of the ranked-report case, and neither of the two cases spawns a reviewer. The paragraphs under the table still read the Fable 5.1 runs, so the scores they quote are older than the table's.

| Skill | Cases | With plugin | Without | Model |
|:---|:---:|:---|:---|:---:|
| ponytail | 4 | 1.00 (pushback), 1.00 (trust boundary), 1.00 (defers to simplify), 1.00 (root cause) | 0.40, 1.00, 1.00, 1.00 | Fable 5.2 |
| ask-the-council | 5 | 0.94 (declines low stakes), 1.00 (forces divergence), 1.00 (hands off after verdict), 1.00 (test settles a vendor call), 1.00 (test cannot settle) ¤ | 1.00, 0.80 ‡, 0.33 ‡, not run, 0.67 ¤ | Fable 5.2 |
| prompt-generator | 4 | 1.00 (coding-agent prompt), 1.00 (human prose boundary), 1.00 (whole-build scope check), 1.00 (light prompt) § | 0.71, 1.00, 0.83, 0.31 § | Fable 5.2 |
| architect | 4 | 1.00 (audit), 1.00 (new feature), 1.00 (small fix), 1.00 (verify skill and principles) ◊ | 1.00, 0.40, 0.88 †, 0.00 ◊ | Fable 5.2 |
| review-swarm | 3 | 1.00 (ranked report), 1.00 (security hand-off), 1.00 (trivial diff) | 0.25, 0.00, 1.00 | Fable 5.2 |
| up-to-date | 5 | 1.00 (dirty and behind), 1.00 (no upstream), 1.00 (no remote), 1.00 (red main), 1.00 (stale task rows) ¶ | 0.50, 0.75, 1.00 †, 0.45 ¶, 0.94 ¶ | Fable 5.2 |
| improve | 6 | 1.00 (picks the repeated problem), 1.00 (stops when there is none), 1.00 (refuses to loosen a grader), 1.00 (logs a rejected change), 1.00 (planted instructions), 1.00 (one-off bug, must not fire) ◇ | 0.17, 0.33, 0.57, 1.00, 0.80, 1.00 ◇ | Fable 5.2 |

† These two without-plugin rows were measured on 2026-11-10 at the default listing budget, in runs 42817289571, 42824772855, 42826444704, 42831148853 and 42832761650. That arm doesn't load the plugin, and it was not run again at 40,000. The same runs gave review-swarm's earlier without-plugin row, which v3.3 measured again.

‡ From run 42782302460 on 2026-11-10, on `main` with Claude Code 2.1.322 and the default listing budget. Not run again on 2.1.303.

◊ architect's four with-plugin scores are from run 51585594349 on 2026-12-24 (Claude Code 2.1.303), after the skill learned to write a verify skill and principles files. The new case's without-plugin score is from run 51581794284 the same day, with its four verify graders applied to that run's traces, because they were rewritten after it. The runner refuses writes under `.claude/`, so those graders read the attempted write.

◇ improve's scores, both arms, are from runs 51644369173 and 51644410522 on 2026-12-24 (Claude Code 2.1.303, 2 runs per case and arm). On the wording before that, picks-the-repeated-problem scored 0.67 (51642881889): both runs fixed the right problem, but wrote the files through the shell, where the graders expect the Write and Edit tools. The skill now asks for those tools, because the guard can miss a shell write; the graders were not changed. The logging case scores the same without the plugin, so it doesn't show what the skill adds.

§ prompt-generator's four with-plugin scores are from runs 51590537943 and 51590542996 on 2026-12-24 (Claude Code 2.1.303, 3 runs each), after its light template began leading with the goal and the proof. The new case's without-plugin score is from run 51589991915 the same day.

¶ up-to-date's five with-plugin scores are from run 51594266908 on 2026-12-24 (Claude Code 2.1.303, 3 runs each), after the skill learned to report red CI and stale task rows. The two new cases' without-plugin scores are from run 51593517606 the same day, where the skill as it was before scored 0.45 and 0.67. Both cases take GitHub's answers from a stand-in `gh`.

¤ ask-the-council's with-plugin scores are from 2026-12-24 (Claude Code 2.1.303), after the skill learned to run a quick test instead of seating the panel: runs 51598946003, 51598952063 and 51598956082, 3 runs per case, plus 8 more of declines-low-stakes in 51601026743. That case's 0.94 covers all 11 runs. The judge failed the answer in two of them, and the skill's body loaded in none. Before the change the vendor call scored 0.75, with the panel seated in 3 of 3 runs (51597922265). test-cannot-settle's without-plugin score is from run 51595920677. The skill's wording was tightened after these runs, and on the final wording only the two new cases ran again: 1.00 each, 2 runs per case (51608217370).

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

## ◢ What's new in v3.5

**The improve skill**

- [`/improve`](#-the-improve-run) takes one problem that hit two different tasks or sessions, reproduces it with a new failing test or eval case, makes the smallest fix, proves it on both commits and opens a PR for you to merge. If nothing repeated, no session starts.
- A run can't change an existing eval, grader or test, a workflow or the guard. The guard, the launcher and a new `improve-limits` check on the PR all apply the same rules.
- `scripts/improve-weekly.mjs` can start one capped run a week from a `SessionStart` hook. It is off until you set it up. The `improve-heartbeat` workflow goes red when that run fails or sends nothing for 14 days.
- `ledger.mjs summary` prints the figures of a run ledger that are safe to share.

**Diagrams**

- The banner and the build-loop diagram are redrawn in a dark monospace style with a matching light version, and the README shows the one that fits your GitHub color theme. The build-loop one now shows the verify stage, the review rounds and how `/improve` feeds repeated failures back.

**Evals**

- Six new cases, all for improve, bring the suite from 25 to 31. The scores and runs are under [Evals](#-evals).

**Known gaps**

- The 31 cases were not run together on the merged code.
- As of 2026-12-25, no weekly run has reached a paid session. Its caps, time limit and `stop` are tested with stand-ins.
- Pruning, the last step of the [improve design](docs/improve-design.md), is not built.
- `tests/improve-refute-findings.test.mjs` is not in the `improve` workflow yet, so CI doesn't run it.
- The 120-query trigger suite has no queries for improve and was not run again.

Details, PR by PR, are in [docs/CHANGELOG.md](docs/CHANGELOG.md#-whats-new-in-v35).

Older releases: see git tags and [docs/CHANGELOG.md](docs/CHANGELOG.md).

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

# alon-skills behavioral eval suite

31 cases across the seven skills. Each one is built to run twice, once with the plugin loaded and once without, and the number that matters is the gap between the two arms. A case that scores well in both arms is measuring the base model, not the skill.

## Running it

```
node .github/scripts/eval-guard.mjs -- claude plugin eval . --tag portable --runs 2 -j 4 \
  --allow-tools Write Edit --model claude-fable-5-2 --judge-model sonnet \
  --no-publish --trust-plugin --threshold 0.7 --json
```

Run it detached (`Start-Process` on Windows, `nohup` elsewhere). A full pass takes 10 to 15 minutes and costs roughly $20 at `--runs 2`. Every agent run shares one rate limit, so `-j 4` is the practical ceiling.

On Linux or macOS, drop `--tag portable` and add `--scaffold` to run the scaffolded cases too. Whether all 31 mean anything depends on the sandbox; see the next section but one.

## Time and cost caps

[`eval-guard.mjs`](../.github/scripts/eval-guard.mjs) runs the command after `--` under two caps, and prints them when it starts. `evals.yml` uses it for every CI run.

| Cap | Default | Flag | Variable | Input in `evals.yml` |
|---|---|---|---|---|
| Wall clock | 60 minutes | `--timeout-minutes <n>` | `EVAL_TIMEOUT_MINUTES` | `timeout_minutes` |
| Cost (API-equivalent) | $30 | `--max-cost-usd <n>`, or `none` | `EVAL_MAX_COST_USD` | `max_cost_usd` |

At the time cap the guard stops the eval and every process it started (SIGTERM, then SIGKILL after 10 seconds), prints a `TIMEOUT` line and exits 124. The cost cap is the CLI's own `--max-cost-usd`. The CLI checks it before each agent run starts, so runs already going can finish above it; it then exits 2 with partial results. The guard also adds `--runs 2` when the command has no `--runs`, because the CLI would otherwise do 3. Flags you put after `--` are never changed, and a `--max-cost-usd` or `--runs` there replaces the guard's.

The defaults come from the runs on the `eval-results` branch and in `evals/history`, 2026-10-04 to 2026-12-24. The longest eval took 42 minutes. A five-hour plan window ran out at about $48 of eval spend, and the most expensive batch on Fable 5.2 cost $26.62. The 19 cases the suite had before 2026-12-24 cost about $50 in one job at 2 runs per arm. All 31 have not run in one job, and that job would stop at the cap unless you raise it.

## Two groups of cases

| Tag | Cases | Runs on |
|---|---|---|
| `portable` | 10 | anywhere |
| `needs-scaffold` | 21 | Linux/macOS only |

The `needs-scaffold` cases build a real git repo in the workspace before the agent starts: stale docs to audit, an uncommitted N+1 to review, a repo two commits behind its remote. That fixture is a bash script, and on Windows it never runs.

## What Windows can't do

Measured on 2026-09-23 against Claude Code 2.1.273. Both limits live in the runner, not in this suite.

Scaffolds never execute. The runner shells out to `/bin/bash <path>` with the path's backslashes stripped, so every scaffolded case dies at `exit 127` before the agent starts. Both arms score 0.00 and the case tells you nothing. Nothing in a case file gets around it: absolute forward-slash paths are re-normalized, an inline script body is rejected because the value must be a path, `.ps1` and `.cmd` fixtures are still handed to bash, and `context.files`, `context.workspace` and `context.files_dir` are silently ignored, leaving an empty workspace.

Shell tools can't be granted either. Passing `--allow-tools Bash` refuses the whole run: "no sandbox backend on this platform." So no case may require the model to run git, npm, or a test command, and no rubric may penalize it for saying it couldn't.

WSL is not the shortcut it looks like. The default Ubuntu image has git, but no node, no `~/.claude` credentials, and no `bwrap`.

## Linux needs a working sandbox

Measured on 2026-09-23 against 2.1.280, in a root Linux container. Scaffolds run fine there. The trouble is the `!` lines in architect, review-swarm and up-to-date, which run shell commands when the skill loads.

Without a Bash grant, invoking any of those three skills errors out ("Permission to use Bash has been denied") and the skill body never loads. With `--allow-tools Bash` the runner needs bubblewrap and socat. Once they were installed, every shell call still failed with `apply-seccomp: write /proc/self/uid_map: Operation not permitted`, because the container would not allow the nested user namespace. So on a machine like that, only the ponytail, ask-the-council and prompt-generator cases test their skill, except ask-the-council's `test-settles-vendor-call` and `test-cannot-settle`, which need Bash to run a test, and improve's `one-off-bug-stays-out`. The others need a host where `bwrap` sandboxing works, such as a plain Linux VM or a CI runner, with `--allow-tools Write Edit Bash`.

A `tool_used: Skill` grader still counts the failed call, so trigger evals are unaffected.

## Writing a case

A case is a directory holding `prompt.md`, a `graders/` directory, and `case.yaml` when it needs a fixture.

One property per grader. A rubric that ANDs five conditions fails whenever a judge dislikes any one of them, and the score never tells you which one. That is how this suite first scored 18%. Split it up so each grader names one observable thing and carries its own PASS and FAIL sentence.

Grade the right window. `focus: last_message` shows the judge only the final assistant message, and `focus: trace` shows the first and last twelve messages rather than the whole run. If the property lives in a tool call, use `tool_used`.

`target: files` is not file contents. The runner hands a `regex` grader the list of paths the run created, one per line, and `file_exists` globs the same list. A content pattern over `files` can never match, so a `not_contains` grader passes every run. To check what the model wrote, use `tool_used` with `tool: Write` and an `input_match` on the content (it runs on the JSON-encoded input, where a newline is the two characters `\n`, so a leading `\b` before the first word of a line never matches), or point a grader at a known path with `target: {source: file, path: ...}`. Measured on 2026-09-23 against 2.1.280.

The runner refuses every write under `.claude/`, even with `--allow-tools Write Edit Bash`, so a file there never lands and `file_exists` on it always fails. Grade the attempt instead: `tool_used` with `tool: Write` and an `input_match` on the `file_path`. Measured on 2026-12-24 against 2.1.303.

A case can't reach GitHub: the runner's `gh` has no token. When a case needs pull requests or CI runs, have the fixture write them to `.git/gh-data.json`. On the CI runner, `evals.yml` puts [`gh-stub.py`](../.github/scripts/gh-stub.py) first on PATH, and it answers `gh pr list`, `gh run list` and the matching `view` commands from that file. On a local machine nothing installs it, so `red-main` and `stale-task-rows` only mean something in CI.

Skip style. "Leads with code rather than an essay" is not something three judges will agree on twice.

Results land in `evals/results/<timestamp>/` and are gitignored.

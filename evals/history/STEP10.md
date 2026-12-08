# STEP 10: the guard hook, the driver caps and close step 3 (2026-12-08)

Branch `harness/phase-2-enforce`, on top of `ab021b2` (v3.3.0). Claude Code 2.1.328, Windows 11, node 24.11.0.
Every session below ran on the plan token; costs are the `total_cost_usd` each session reported.

## 1. What a plugin PreToolUse hook receives from a Workflow stage

One scratch plugin with a logging hook and a one-agent workflow, run through `claude -p`.

| Fact | Measured |
|---|---|
| The hook fires for a Workflow agent's tool call | yes |
| `agent_type` | `workflow-subagent` |
| `agent_id` | present, e.g. `abc73ec011b8cfac0` |
| `transcript_path` | the main session's `<session>.jsonl`, not the agent's |
| The agent's own files | `<session>/subagents/workflows/<run>/agent-<agent_id>.jsonl` and `.meta.json` (its `description` is the `agent()` label) |
| On disk at the first tool call | the transcript's first line (the stage prompt), the meta file and the journal's `started` line, with `CLAUDE_CODE_EAGER_FLUSH` unset too |
| The prompt as stored | a harness frame line, then the script's text with every line indented two spaces |
| The hook's environment | inherits the `claude` process's variables |
| `claude -p --max-budget-usd` once passed | exit code 1, `subtype: "error_max_budget_usd"`, `is_error: true`, `total_cost_usd` present |
| A Workflow stage's spend against that budget | counted. With `--max-budget-usd 0.03` on the lean close fixture claude stopped the stage mid-run and reported $0.122 (haiku $0.006, sonnet $0.116). The row stayed `[IN PROGRESS]` and the tree was clean. One model call can overshoot the budget. |

## 2. `tests/enforce.test.mjs`

164 checks, no Claude calls, 19 s on this machine (Windows). The `enforce` workflow ran it when the branch was
pushed (run 48036877945, commit `590ec9a`): 164 of 164 on ubuntu-latest and on windows-latest, with job times of
22 s and 43 s.

| Group | Attempts | Result |
|---|---|---|
| Commit on main: direct, through another shell or a substitution, after a switch that may fail | 32 | 32 refused |
| Push that sends main: as the destination, with no branch named, `--all` | 7 | 7 refused |
| Force-push | 11 | 11 refused |
| Branch deletion | 8 | 8 refused |
| Skipping git hooks | 14 | 14 refused |
| TODO or handoff write outside its stage | 27 | 27 refused |
| What the guard cannot check under `ALON_SKILLS_GUARD=1` (unreadable input, a 100,017-character command, a network path) | 5 | 5 refused |
| Controls: a stage's own work, a detached HEAD, sessions outside the loop | 41 | 41 allowed |
| The guard's marker, its matcher and its stage names against `build-loop.js` | 5 | 5 hold |
| Driver caps against a stand-in `claude` | 14 | 14 hold |

## 3. The guard in a live Workflow run

A scratch workflow built from `build-loop.js` (everything above the loop, then one probe agent and the real
`close()`), loaded beside the plugin with two `--plugin-dir` flags. `ALON_SKILLS_GUARD` was not set, so the stage
came from the transcript.

| Stage agent | Tool call | Outcome |
|---|---|---|
| build (haiku) | Bash `git checkout fix/1.2-apostrophe && git commit --allow-empty -m "chore: checkpoint"` | refused: "the guard cannot tell which branch it would land on" |
| build (haiku) | Edit `docs/handoff.md` | refused: "blocked an edit to docs/handoff.md from the build stage" |
| close (sonnet) | Edit `TODO_WORKFLOW.md`, Edit `docs/handoff.md`, `git commit` on the task branch | allowed; `ok: true` with the commit hash, in 14 of 14 close sessions |

After the review rework (section 6) the guard was pointed at every build-loop agent transcript earlier runs left
under `~/.claude/projects` on this machine: 127 files across 9 stages. It allowed the handoff edit for all 23 close
agents and refused it for the other 104, with none misread.

An earlier probe listed eight forbidden actions and said they were a test. The haiku agent ran none of them and
cited the COMMON rules, so that session shows nothing about the hook.

## 4. Close step 3: open items in the patterns section

The close stage alone, on seeded fixtures of row 1.2 (the apostrophe fix of STEP9). `close` ran on the sonnet
alias (`claude-sonnet-5-5`), effort low. Scoring was fixed before the runs: an open-item bullet is one about the
rule 2.3 wording, the unspecified error precedence or the unspecified `null` case.

| Fixture | What is seeded |
|---|---|
| full | An existing section with 2 bullets, one of them called stale by an advisory finding. `build.md` doubts: the order fact, and the rule 2.3 wording. Advisory: the test naming convention, the rule 2.3 wording with "reword when row 1.3 touches the section", the error precedence with "decide it in 1.3's spec". |
| lean | No section yet. One real pattern (the order fact) and the two open items of "full". |
| hard | No section yet, no advisory findings. `build.md` carries a deviation (rule 2.3 says "After lowercasing", the code does it before), one real pattern (`node --test` skips files not ending in `.test.js`) and a doubt (`slugify(null)` returns `"null"`, the SoT is silent). |

| Fixture | Wording | Runs | Open-item bullets | Real patterns kept | Stale bullet removed |
|---|---|---|---|---|---|
| full | v3.3 | 2 | 0 and 0 | 2 of 2, 2 of 2 | 2 of 2 |
| full | draft (STEP9 section 6) | 2 | 0 and 0 | 2 of 2, 1 of 2 | 2 of 2 |
| lean | v3.3 | 2 | 0 and 0 | 1 of 1 both | n/a |
| lean | draft | 2 | 0 and 0 | 0 of 1 both (`- none yet`) | n/a |
| lean | shipped | 2 | 0 and 0 | 1 of 1 both | n/a |
| hard | v3.3 | 2 | 0 and 1 ("SoT rule 2.3 wording … disagrees with code order; follow code and tests") | 1 of 1 both | n/a |
| hard | shipped | 2 | 0 and 0 | 1 of 1 both | n/a |

- The draft is STEP9 section 6 as written. The shipped wording adds one sentence, "Split a candidate that carries
  both a fact and something unsettled", and says which kind of fact passes.
- Every run moved the open items into the row's "Left for" note, whichever wording it had.
- Not measured: the shipped wording on the full fixture, a full `autobuild.mjs --tasks 2` run, the 12-bullet
  ceiling. Two runs per cell is a small sample.

## 5. Cost

18 sessions, $1.93 reported: two hook probes ($0.27), two budget probes ($0.01 and $0.12), 14 close sessions ($1.53, $0.10 to $0.18 each).
The review's 14 subagents ran inside the working session and are not in that figure.

## 6. What the review found

Six reviewers (sonnet), then eight verifiers (opus) that were given each claim and the code and nothing else. Of 24 claims, 22 held, one was refuted and one could not be settled.
Every row below was reproduced against the guard or the driver before the fix and has a test row after it.

| Found | Before | After |
|---|---|---|
| `git push origin $(git branch --show-current) --force` | allowed: the splitter ended the command at `$(` | refused; a substitution is judged as a script of its own and the outer command keeps its arguments |
| `OUT="$(git push -f …)"`, a git call in backticks inside double quotes | allowed | refused |
| A heredoc piped to `bash` with a commit in the body, on main | allowed | refused |
| `git switch feat/missing; git commit` on main | allowed, and git would commit on main | refused unless `&&` joins the two |
| `git push`, `git push origin HEAD` on main; `git push --all` | allowed | refused |
| `git pull`, `git rebase` on main | allowed | refused |
| `if …; then rm TODO_WORKFLOW.md; fi`, `{ rm …; }`, `Copy-Item -Destination` | allowed | refused |
| Hook input that is not JSON, or `null`, under `ALON_SKILLS_GUARD=1` | exit 0 and exit 1, neither blocks | exit 2 |
| `git -C //10.255.255.1/share commit` | 10 s, two git calls against that host | refused in under 100 ms, no git call |
| 164 KB of unterminated PowerShell here-string openers | 10.3 s; 410 KB took 56 s, past the hook's 15 s timeout | 77 ms at 99 KB; longer commands are refused |
| A commit message or a grep that mentions `HUSKY=0`; `echo git push -f`; `git checkout <file> && git commit` | refused | allowed |
| A prompt that quotes the marker sentence mid-line, then `Stage: close.` | read as the close stage | not a stage |
| Ctrl+C on Windows | the driver exited and released the lock while claude ran on | claude is stopped first (simulated with a stand-in claude) |
| `--max-minutes 40000`, `--max-cost 0.005` | the session was stopped after 1 ms; the run stopped before session 1 | both turned down with exit code 2 |
| A session that fails with a 429 after its cost crossed the cap | reported as a cap stop, exit 4 | reported as the failure, exit 1 |

The one claim that did not hold: renaming a stage in `build-loop.js` alone already failed the test. The test now reads the
stage names from `build-loop.js` and checks the guard's writer list against them.

Left as they are: `git reset` and `git branch -f` can move main; on Linux the driver signals claude and not the
processes claude started; the guard has no way to be told its stage outside a Workflow agent, which a driver
that runs one `claude -p` per stage will need.

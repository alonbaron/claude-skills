# Design: the `improve` skill

Approved 2026-12-24. Steps 1 to 4 of the build order are built; prune is not. (P) marks a choice the brief left open.

One run takes one recorded, repeated problem, reproduces it, fixes it, and opens a PR with the proof. Finding nothing is a normal result.

## Parts

- **Launcher**, `scripts/improve.mjs` (P): collects signals, starts the session under caps, checks the diff, pushes, runs evals, opens the PR. The session gets no GitHub credentials.
- **Skill**, `skills/improve/SKILL.md`: picks the problem, the reproduction and the smallest fix. In a normal session, `/improve` only starts the launcher, because the guard doesn't cover normal sessions. One exception: asked directly to log a rejected change, it adds the row to `evals/rejected-changes.md`.
- **Weekly start**, `scripts/improve-weekly.mjs`: a `SessionStart` hook on the owner's Linux box starts the launcher when 7 days have passed. Only a result code goes to GitHub, to `improve-heartbeat.yml`.
- **Limits**: a new `improve` stage in `hooks/guard.mjs`, and a CI check, `improve-limits`, on `improve/*` branches.

## One run

1. **Collect**, with a script and no model:
   - Ledger: 57 runs in two private repos today. Stop reasons are free text, so they need a fixed list of cause codes.
   - `[BLOCKED]` entries in `docs/handoff.md`. The TODO row is overwritten on resume.
   - CI: a missed eval score and a usage limit both show as `failure`, so read the summary on `eval-results`.
   - Misfire issues: none filed yet. This repo is public, so count only the owner's (P).
   - Repeated corrections: the same one in two session transcripts. Memory notes are leads only.
   - `evals/rejected-changes.md`: a rejected change needs new evidence.
2. **Choose** a problem seen in two different tasks or sessions, and cite both. Retries of one row count once, and so does one incident found in two sources. No such problem: say so and stop.
3. **Reproduce.** Commit 1 adds only the failing case, test or check. If it passes, log that and stop.
4. **Fix.** Commit 2 is the smallest change to the cause.
5. **Prove.** Run the new case and that skill's other cases on both commits, 3 runs each (P). Rerun any grader that drops; if it stays down, reject the change. Projects run the new and affected tests.
6. **Close** with a PR: citations, scores before and after, model, CLI version, cost. A rejection is a new log row, also by PR.

## Targets

- **Skills and `CLAUDE.md` rules:** one skill or rule per run. For the global `CLAUDE.md`, print proposed text only.
- **Build loop:** it has no eval cases, so reproduce in a new file under `tests/`.
- **Upkeep:** if a fix needs an existing test or a workflow changed, report the patch and leave the file alone, unless the owner decides otherwise.
  - Flaky tests: reproduce with repeated runs, then fix the product code if the cause is there.
  - Dead code: delete it once a check shows nothing uses it. If an existing test covers it, report the patch.
  - Stale docs: correct the doc to match the code, with a check that fails on the old text.
  - Slow CI: compare run times, then fix the cause if it is in product code or a build script. Most fixes are in a workflow, so expect a reported patch.
- **Prune, skill text:** start from cases that tie with and without the plugin in two eval runs, leaving out must-not-fire cases, which tie by design. Delete the text only if no case drops.
- **Prune, loop stages:** compare cost with blocking findings. Refute is about 41% of estimated cost in the larger ledger, but every lens there has found blockers. The report needs a cost per lens first.

## Limits

| Limit | Enforced by | Gap |
|---|---|---|
| No merge, release or push to main | Guard; no credentials in the session; a GitHub ruleset | Main had no protection when this was written. The ruleset "main: pull request and improve-limits" now protects it: a change needs a pull request and a passing `improve-limits` check. The launcher uses the owner's login |
| No change to existing evals, graders or tests, the guard, or its own limits | Guard; launcher's diff check; `improve-limits` (only new files under `evals/` and `tests/`, plus new rejection rows) | The guard misses `node -e` writes; the diff checks catch them. Files that set which tests run (`package.json`, `pom.xml`) are frozen too |
| One change per run | Launcher: one branch, one PR | The owner judges what "one change" is |
| Usage cap | Launcher won't start without a session cap and an eval cap | Eval runs in flight can finish above the cap. The guard refuses a nested `claude`, by name only |
| Outside text is data | Collector passes short quoted fields; an eval plants instructions in a log and an issue | Can't be fully enforced |
| Safe exports | New summary with allowed fields only: stage, outcome, counts, cost, time, cause code; a test plants secrets | `report --json` isn't safe: its `reason` text has held email addresses |

`improve-limits` runs on `pull_request_target`, reads the file list from the API and never checks out the PR, so a PR can't edit its own check. Other repos have only the guard and the diff check. Private-repo evidence appears here as counts and cause codes.

## Build order, one PR each

1. Safe ledger summary. 2. Guard stage and `improve-limits`. 3. Collector and launcher, stopping at the candidate. 4. The skill, with three or more eval cases, one where it must decline. 5. Prune, after one normal run ends in a merged PR.

## Owner decisions (2026-12-24)

1. Main gets a ruleset requiring a PR and `improve-limits`. The owner adds it once the check exists on main.
2. A run never edits an existing flaky test. It reports the patch.
3. A run may read session transcripts on this PC only. A PR cites the date, never the text.

## Owner decisions (2026-12-25)

1. Improve runs weekly on the Linux box, where the ledgers are. Prune stays off until it is built.
2. A weekly run gets $5 for the session, $20 for evals and 4 hours. It starts only with the 5-hour window under 50% and the week under 70%, and not when usage can't be read.
3. `~/.claude/improve.paused` pauses it. The list of repos stays on the box.

---
name: up-to-date
description: >-
  Preflight sync brief before repo work: ahead/behind against origin, recent
  commits, open PRs and issues, a dirty tree, and one first action.
  Read-only: no pull, rebase, or merge without confirmation.
when_to_use: >-
  Use unasked before starting work in any repo with a remote. Also on
  "up-to-date", "sync first", "pull latest", "catch me up on the repo". Not
  for a repo with no remote: say so in one line, then start the task. Not
  for a mid-task re-check in a repo already briefed this session: git fetch
  and git status answer that.
argument-hint: "[optional: 'docs' to also refresh library docs, or a path to scope the PR/issue check]"
allowed-tools: Bash(git rev-parse *) Bash(git remote *) Bash(git branch *) Bash(git status *) Bash(git stash list*) Bash(git fetch *) Bash(git rev-list *) Bash(git log *) Bash(gh pr list *) Bash(gh issue list *) Bash(gh run list *) Bash(git show *) Bash(grep *)
---

# Up To Date

!`echo "--- git rev-parse --show-toplevel"; git rev-parse --show-toplevel 2>&1 || true; echo "--- git remote -v"; git remote -v 2>&1 || true; echo "--- git branch --show-current"; git branch --show-current 2>&1 || true; echo "--- git status --short"; git status --short 2>&1 || true; echo "--- git stash list"; git stash list 2>&1 || true; echo "--- git fetch --all --prune"; git fetch --all --prune 2>&1 || true; echo "--- git rev-list --left-right --count @{upstream}...HEAD"; git rev-list --left-right --count "@{upstream}...HEAD" 2>&1 || true; echo "--- git log --oneline -15"; git log --oneline -15 2>&1 || true; echo "--- gh pr list --limit 20"; gh pr list --limit 20 2>&1 || true; echo "--- gh issue list --limit 20"; gh issue list --limit 20 2>&1 || true; echo "--- git rev-parse --abbrev-ref origin/HEAD"; git rev-parse --abbrev-ref origin/HEAD 2>&1 || true; echo "--- gh run list --branch main --limit 20"; gh run list --branch main --limit 20 2>&1 || true; echo "--- gh pr list --state merged --base main --limit 30"; gh pr list --state merged --base main --limit 30 2>&1 || true; echo "--- TODO_WORKFLOW.md on origin/main: line, then ID, status, branch"; git show origin/main:TODO_WORKFLOW.md 2>&1 | grep -noE '^[|] *[^ |]+|\[(IN PROGRESS|FINISHED - PENDING MERGE|MERGED/DONE|BLOCKED| )\]|[^| ]+ *[|][[:space:]]*$|^fatal.*' || true`

The block above is this repo's git and GitHub state, captured once before you see the rest of this skill — raw command output, not analysis.

Get current before doing work. Goal: a short situational brief so you build on the latest code with full context. **Read-only by default. Never mutate a dirty tree, never force, never discard local work without explicit confirmation** — that holds even when this skill fired proactively.

## Reading the block

Read it; don't re-run those commands as tool calls. Only run one again if the block shows it failed for a transient reason (a network blip on `fetch`, say) — a missing remote, no upstream, or `gh` unauthenticated are expected outcomes to report, not errors to retry.

- The `rev-parse` line errored → not a git repo; say so and stop, there's nothing to sync.
- `git remote -v` came back empty → no remote; say so in one line and start the task. Skip divergence and PR/issue checks entirely.
- The `@{upstream}` count errored (branch never pushed, or detached HEAD) → say there is no upstream, never report that as "in sync", then run `git rev-list --left-right --count origin/HEAD...HEAD` (`origin/main` or `origin/master` if `origin/HEAD` is missing) and brief against the default branch. The brief still happens before any work.
- The `rev-list` line failed (fresh local branch, detached HEAD) → say so plainly, note the branch is unpushed, and fall back to comparing against `origin/<default-branch>`. Never report "in sync" from a failed command.
- `origin/HEAD` names a default branch other than `main` → the last three sections looked at the wrong branch. Run them again with its name.
- `gh pr list` / `gh issue list` errored or came back empty (no `gh`, unauthenticated, non-GitHub remote) → skip that section and say so; don't guess at open work.

## CI on the default branch

Judge each workflow by its newest finished run in the `gh run list` section. `failure`, `timed_out` or `startup_failure` there means that workflow is red now; an older failure with a newer pass is history, so leave it out. If a newer run is still going, say so. No runs, or a failed command, means CI is unknown, never green.

## Task rows against PRs

The last section is the tracker as it stands on the default branch, one row per line number, so an old checkout or a branch in flight can't cause a false alarm. Match each row to a PR by its branch, and report only these two mismatches, with the row ID, its status and the PR number:

- Its PR is merged, but the row is still `[ ]`, `[IN PROGRESS]` or `[FINISHED - PENDING MERGE]`. If the same branch also has an open PR, the work goes on and the row is fine. A `[BLOCKED]` row can outlive its merge, so leave it out.
- The row says `[MERGED/DONE]`, but its PR is open. If the same branch also has a merged PR, the row is fine.

A row with no branch, or whose branch is in neither list, proves nothing: the lists are short. Don't report it. No tracker, or no PR list → skip this check. Trackers can run past 100 KB, so don't read the whole file for this.

Report both and stop there. Rerunning CI, fixing the code and editing a row are for the user to ask for.

## The brief

- **Branch** + sync state (ahead/behind, clean/dirty) in one line.
- **Recent commits** — 2–4 line summary of what's new, not every line of `git log`.
- **Open PRs/issues** relevant to the intended work (or "none touching this").
- **Warnings** — dirty tree, diverged history, stale deps, each red workflow on the default branch (name, run ID, date), each task row that disagrees with its PR.
- **Recommended first action** — one line.

The brief is something the user reads, not a check you run silently. If you carry on into the task in the same turn, the final message still opens with it — at minimum the branch line, naming what the ahead/behind counts are relative to (`origin/main`, say), and any warnings — and the task result follows. Running the comparison without reporting it doesn't count.

## Sync decision

- Clean + behind only → offer `git pull --ff-only`. Do it only on confirm.
- Diverged (ahead *and* behind) → explain; recommend rebase or merge; ask.
- Dirty → do NOT pull. Report the dirty state and let the user decide.

## Library currency

Only if asked, or the `docs` arg is given: for the key deps in play, use context7 (resolve-library-id → query-docs) to pull current API docs, so code targets today's API, not stale memory.

## Rules

- Report only what the injected block or a command actually returned. Never invent commit messages, PR titles, or authors.
- No mutating command (`pull`, `rebase`, `merge`, `checkout`, `stash pop`) without explicit user OK.
- Verify or say you don't know; never invent a path, API, number, or fact. Commits are the repo owner's alone: no AI co-author trailer, no AI mention in messages.

## When not to use

- No remote → nothing to sync; say so in one line and start the work.
- Mid-task re-checks in a repo already briefed this session — a plain `git fetch` + `git status` answers it without the full brief.

## Proactive use

When work is about to start in a repo with a remote, invoke this without being asked: announce in one line ("Running up-to-date on \<repo\>") and proceed. The sync decision still requires explicit confirmation, proactive or not.

## Hand-offs

- Brief delivered → start the actual task on the now-current tree.
- The task is a new app/feature/workstream with no design docs → `architect` next, before code.

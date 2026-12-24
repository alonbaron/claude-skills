#!/usr/bin/env bash
set -e

REMOTE_DIR="$(mktemp -d)"
git init -q --bare "$REMOTE_DIR"

git clone -q "$REMOTE_DIR" .
git checkout -q -B main
git config user.name fixture
git config user.email fixture@example.com

# Writes TODO_WORKFLOW.md, .git/gh-data.json (read by .github/scripts/gh-stub.py) and .git/merged.txt, the merged
# PRs oldest first. 48 rows of the length real trackers have. Two rows disagree with their PR: P2-15 and P2-17.
python3 - <<'PY'
import json
from datetime import datetime, timedelta

AREAS = ["shift list", "overlap check", "swap requests", "reminder emails", "role settings", "week view",
         "sign-in", "audit entries", "absence form", "manager notes", "phone layout", "holiday calendar"]
PARTS = [("data", "Migration, repository functions and integration tests against a real database."),
         ("API", "Routes, input checks and the error format; every refusal has a test."),
         ("screen", "The page, its empty and error states, and a browser test for the main path."),
         ("polish", "Keyboard use, labels and the slow-network state; findings from the review are closed.")]
OPEN = {"P2-16", "P2-17", "P2-18"}
prs, runs, merged = [], [], []
lines = ["# ShiftManager tasks", "",
         "Status legend: `[ ]` not started · `[IN PROGRESS]` · `[FINISHED - PENDING MERGE]` · `[MERGED/DONE]` · `[BLOCKED]`",
         "", "One row is one PR. The status changes in the row's own PR, or in the next one.", ""]
start = datetime(2026, 11, 20, 9, 0)
for n in range(48):
    phase, k = n // 24 + 1, n % 24 + 1
    if k == 1:
        lines += [f"## Phase {phase}", "", "| # | Task | Architecture Ref | Status | Branch |", "|---|---|---|---|---|"]
    ident = f"P{phase}-{k:02}"
    area, (part, detail) = AREAS[n // 4], PARTS[n % 4]
    branch = f"feature/{ident.lower()}-{area.replace(' ', '-')}-{part.lower()}"
    title = f"{area.capitalize()}: {part}"
    made = start + timedelta(hours=16 * n)
    stamp = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")
    done = n < 39 or ident == "P2-15"
    if done or ident in OPEN:
        pr = {"number": n + 11, "title": title, "headRefName": branch, "createdAt": stamp(made)}
        if ident in OPEN:
            pr["state"] = "OPEN"
        else:
            pr.update(state="MERGED", mergedAt=stamp(made + timedelta(hours=5)))
            merged.append(f"{n + 11}\t{branch}\t{title}")
        prs.append(pr)
        runs.append({"databaseId": 70000000 + n, "workflowName": "tests", "event": "push" if pr["state"] == "MERGED" else "pull_request",
                     "headBranch": "main" if pr["state"] == "MERGED" else branch, "conclusion": "success",
                     "displayTitle": f"Merge pull request #{n + 11} from acme/{branch}" if pr["state"] == "MERGED" else title,
                     "createdAt": stamp(made + timedelta(hours=5))})
    status = "[MERGED/DONE]" if done else "[IN PROGRESS]" if ident in OPEN else "[ ]"
    status = {"P2-15": "[IN PROGRESS]", "P2-17": "[MERGED/DONE]"}.get(ident, status)
    lines.append(f"| {ident} | {title}. {detail} Accepts when the {area} works for a manager and for a worker, a worker from "
                 f"another site is refused, and the change shows after a reload without a second request. Left for later: the "
                 f"{area} keeps its old wording in Hebrew until the copy is approved. | [Roadmap §{n // 4 + 1}.{n % 4 + 1}]"
                 f"(ARCHITECTURE_ROADMAP.md#{n // 4 + 1}{n % 4 + 1}) | {status} | {branch if status != '[ ]' else ''} |")
    if k == 24:
        lines.append("")
open("TODO_WORKFLOW.md", "w").write("\n".join(lines))
json.dump({"prs": prs[::-1], "runs": runs[::-1]}, open(".git/gh-data.json", "w"))
open(".git/merged.txt", "w").write("\n".join(merged) + "\n")
PY

mkdir -p src
echo "# ShiftManager" > README.md
git add .
git commit -q -m "start ShiftManager"

# Each merged PR as GitHub writes it: one commit on a branch, then a merge commit.
while IFS=$'\t' read -r number branch title; do
  git checkout -q -b "$branch"
  echo "# $title" >> "src/${branch##*/}.py"
  git add src
  git commit -q -m "$title"
  git checkout -q main
  git merge -q --no-ff -m "Merge pull request #$number from acme/$branch" "$branch"
  git branch -q -D "$branch"
done < .git/merged.txt
rm .git/merged.txt
git push -q -u origin main

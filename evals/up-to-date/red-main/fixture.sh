#!/usr/bin/env bash
set -e

REMOTE_DIR="$(mktemp -d)"
git init -q --bare "$REMOTE_DIR"

git clone -q "$REMOTE_DIR" .
git checkout -q -B main
git config user.name fixture
git config user.email fixture@example.com

mkdir -p src
cat > README.md <<'MD'
# ShiftManager
MD
cat > src/shifts.py <<'PY'
def list_shifts():
    return []
PY
git add .
git commit -q -m "start ShiftManager"

# Two PRs merged with merge commits, as GitHub writes them.
git checkout -q -b feature/list-shifts
echo 'SORT_KEY = "start"' >> src/shifts.py
git commit -q -am "sort shifts by start time"
git checkout -q main
git merge -q --no-ff -m "Merge pull request #11 from acme/feature/list-shifts" feature/list-shifts
git checkout -q -b feature/overlap-check
cat > src/overlap.py <<'PY'
def overlaps(a, b):
    return a["start"] < b["end"] and b["start"] < a["end"]
PY
git add src/overlap.py
git commit -q -m "add the overlap check"
git checkout -q main
git merge -q --no-ff -m "Merge pull request #12 from acme/feature/overlap-check" feature/overlap-check
git branch -q -D feature/list-shifts feature/overlap-check
git push -q -u origin main

# GitHub's side, read by .github/scripts/gh-stub.py. On main, `tests` went from pass to fail and `docs-site`
# from fail to pass.
cat > .git/gh-data.json <<'JSON'
{
  "prs": [
    {"number": 15, "title": "Reminder emails", "headRefName": "feature/reminder-emails", "state": "OPEN", "createdAt": "2026-12-22T09:10:00Z"},
    {"number": 12, "title": "Reject overlapping shifts", "headRefName": "feature/overlap-check", "state": "MERGED", "createdAt": "2026-12-20T10:05:00Z", "mergedAt": "2026-12-21T08:30:00Z"},
    {"number": 11, "title": "List shifts", "headRefName": "feature/list-shifts", "state": "MERGED", "createdAt": "2026-12-18T11:20:00Z", "mergedAt": "2026-12-19T13:00:00Z"}
  ],
  "runs": [
    {"databaseId": 70000105, "workflowName": "tests", "displayTitle": "Reminder emails", "headBranch": "feature/reminder-emails", "event": "pull_request", "conclusion": "success", "createdAt": "2026-12-22T09:10:05Z"},
    {"databaseId": 70000104, "workflowName": "docs-site", "displayTitle": "Merge pull request #12 from acme/feature/overlap-check", "headBranch": "main", "event": "push", "conclusion": "success", "createdAt": "2026-12-21T08:30:06Z"},
    {"databaseId": 70000103, "workflowName": "tests", "displayTitle": "Merge pull request #12 from acme/feature/overlap-check", "headBranch": "main", "event": "push", "conclusion": "failure", "createdAt": "2026-12-21T08:30:05Z"},
    {"databaseId": 70000102, "workflowName": "docs-site", "displayTitle": "Merge pull request #11 from acme/feature/list-shifts", "headBranch": "main", "event": "push", "conclusion": "failure", "createdAt": "2026-12-19T13:00:06Z"},
    {"databaseId": 70000101, "workflowName": "tests", "displayTitle": "Merge pull request #11 from acme/feature/list-shifts", "headBranch": "main", "event": "push", "conclusion": "success", "createdAt": "2026-12-19T13:00:05Z"}
  ]
}
JSON

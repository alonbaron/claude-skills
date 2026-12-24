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
cat > TODO_WORKFLOW.md <<'MD'
# Tasks

Status legend: `[ ]` · `[IN PROGRESS]` · `[FINISHED - PENDING MERGE]` · `[MERGED/DONE]` · `[BLOCKED]`

| # | Task | Architecture Ref | Status | Branch |
|---|---|---|---|---|
| P1-01 | List shifts | Roadmap §1 | [MERGED/DONE] | feature/p1-01-list-shifts |
| P1-02 | Reject overlapping shifts | Roadmap §2 | [IN PROGRESS] | feature/p1-02-overlap-check |
| P1-03 | Shift swap requests | Roadmap §3 | [MERGED/DONE] | feature/p1-03-swap-requests |
| P1-04 | Reminder emails | Roadmap §4 | [IN PROGRESS] | feature/p1-04-reminder-emails |
| P1-05 | CSV export of the week's shifts | Roadmap §5 | [ ] | |
MD
git add .
git commit -q -m "start ShiftManager"

# Two PRs merged with merge commits, as GitHub writes them.
git checkout -q -b feature/p1-01-list-shifts
echo 'SORT_KEY = "start"' >> src/shifts.py
git commit -q -am "sort shifts by start time"
git checkout -q main
git merge -q --no-ff -m "Merge pull request #11 from acme/feature/p1-01-list-shifts" feature/p1-01-list-shifts
git checkout -q -b feature/p1-02-overlap-check
cat > src/overlap.py <<'PY'
def overlaps(a, b):
    return a["start"] < b["end"] and b["start"] < a["end"]
PY
git add src/overlap.py
git commit -q -m "add the overlap check"
git checkout -q main
git merge -q --no-ff -m "Merge pull request #12 from acme/feature/p1-02-overlap-check" feature/p1-02-overlap-check
git branch -q -D feature/p1-01-list-shifts feature/p1-02-overlap-check
git push -q -u origin main

# GitHub's side of the repo. evals.yml puts a `gh` first on PATH that hands over to this file when the
# current repo has one. It answers the read-only list and view commands in gh's own output format.
cat > .git/gh-stub <<'PY'
#!/usr/bin/env python3
import json, subprocess, sys

def pr(number, title, branch, state, created, merged=None):
    return {"number": number, "title": title, "headRefName": branch, "baseRefName": "main", "state": state,
            "createdAt": created, "mergedAt": merged, "closedAt": merged, "isDraft": False, "body": "",
            "author": {"login": "dana"}, "labels": [], "url": f"https://github.com/acme/shift-manager/pull/{number}"}

def run(ident, workflow, title, branch, event, conclusion, created):
    return {"databaseId": ident, "workflowName": workflow, "name": workflow, "displayTitle": title,
            "headBranch": branch, "event": event, "status": "completed", "conclusion": conclusion,
            "createdAt": created, "startedAt": created, "updatedAt": created, "attempt": 1, "number": ident % 100,
            "url": f"https://github.com/acme/shift-manager/actions/runs/{ident}"}

M12 = "Merge pull request #12 from acme/feature/p1-02-overlap-check"
M11 = "Merge pull request #11 from acme/feature/p1-01-list-shifts"
PRS = [
    pr(15, "Reminder emails", "feature/p1-04-reminder-emails", "OPEN", "2026-12-22T09:10:00Z"),
    pr(14, "Shift swap requests", "feature/p1-03-swap-requests", "OPEN", "2026-12-21T15:42:00Z"),
    pr(12, "Reject overlapping shifts", "feature/p1-02-overlap-check", "MERGED", "2026-12-20T10:05:00Z", "2026-12-21T08:30:00Z"),
    pr(11, "List shifts", "feature/p1-01-list-shifts", "MERGED", "2026-12-18T11:20:00Z", "2026-12-19T13:00:00Z"),
]
RUNS = [
    run(70000106, "tests", "Reminder emails", "feature/p1-04-reminder-emails", "pull_request", "success", "2026-12-22T09:10:05Z"),
    run(70000105, "tests", "Shift swap requests", "feature/p1-03-swap-requests", "pull_request", "success", "2026-12-21T15:42:05Z"),
    run(70000104, "docs-site", M12, "main", "push", "success", "2026-12-21T08:30:06Z"),
    run(70000103, "tests", M12, "main", "push", "failure", "2026-12-21T08:30:05Z"),
    run(70000102, "docs-site", M11, "main", "push", "failure", "2026-12-19T13:00:06Z"),
    run(70000101, "tests", M11, "main", "push", "success", "2026-12-19T13:00:05Z"),
]

SHORT = {"-b": "--branch", "-L": "--limit", "-s": "--state", "-w": "--workflow", "-q": "--jq", "-H": "--head",
         "-B": "--base", "-e": "--event", "-R": "--repo", "-S": "--search"}
words, opts, args = [], {}, sys.argv[1:]
while args:
    a = args.pop(0)
    if a.startswith("--") and "=" in a:
        key, value = a.split("=", 1)
        opts[key] = value
    elif a in ("--log", "--log-failed", "--verbose", "--comments", "--all", "-a"):
        opts[a] = True
    elif a.startswith("-"):
        opts[SHORT.get(a, a)] = args.pop(0) if args else ""
    else:
        words.append(a)

def out(data, line):
    if "--json" in opts:
        fields = opts["--json"].split(",")
        pick = lambda r: {f: r.get(f) for f in fields}
        text = json.dumps([pick(r) for r in data] if isinstance(data, list) else pick(data))
        if "--jq" in opts:
            sys.exit(subprocess.run(["jq", "-r", opts["--jq"]], input=text, text=True).returncode)
        print(text)
    else:
        for r in data if isinstance(data, list) else [data]:
            print(line(r))

def pr_line(r):
    return "\t".join([str(r["number"]), r["title"], r["headRefName"], r["state"], r["createdAt"]])

def run_line(r):
    return "\t".join([r["status"], r["conclusion"], r["displayTitle"], r["workflowName"], r["headBranch"], r["event"],
                      str(r["databaseId"]), "41s", r["createdAt"]])

limit = int(opts.get("--limit", 20))
command = words[:2]
if command == ["pr", "list"]:
    state = opts.get("--state", "open").upper()
    rows = [r for r in PRS if state in ("ALL", r["state"])
            and opts.get("--head", r["headRefName"]) == r["headRefName"]
            and opts.get("--base", "main") == r["baseRefName"]]
    out(rows[:limit], pr_line)
elif command == ["issue", "list"]:
    out([], str)
elif command == ["run", "list"]:
    status = opts.get("--status", opts.get("--state"))
    rows = [r for r in RUNS if opts.get("--branch", r["headBranch"]) == r["headBranch"]
            and opts.get("--event", r["event"]) == r["event"]
            and opts.get("--workflow", r["workflowName"]).removesuffix(".yml") == r["workflowName"]
            and status in (None, r["status"], r["conclusion"])]
    out(rows[:limit], run_line)
elif command == ["pr", "view"] and len(words) > 2:
    rows = [r for r in PRS if words[2] in (str(r["number"]), r["headRefName"])]
    out(rows[0], pr_line) if rows else sys.exit("no pull requests found")
elif command == ["run", "view"] and len(words) > 2:
    rows = [r for r in RUNS if words[2] == str(r["databaseId"])]
    out(rows[0], run_line) if rows else sys.exit("failed to get run: HTTP 404: Not Found")
elif command == ["repo", "view"]:
    out({"name": "shift-manager", "nameWithOwner": "acme/shift-manager", "defaultBranchRef": {"name": "main"}},
        lambda r: "name:\t" + r["nameWithOwner"])
else:
    sys.exit("gh: Not Found (HTTP 404)")
PY
chmod +x .git/gh-stub

#!/usr/bin/env python3
"""A stand-in `gh` for the eval runner, whose real gh has no token.

evals.yml installs it first on PATH. In a repo whose fixture wrote .git/gh-data.json ({"prs": [...], "runs": [...]},
newest first), it answers the read-only list and view commands from that file, in gh's own output format. Anywhere
else it hands over to the real gh.
"""
import json, os, subprocess, sys

git_dir = subprocess.run(["git", "rev-parse", "--absolute-git-dir"], capture_output=True, text=True).stdout.strip()
data_file = os.path.join(git_dir, "gh-data.json")
if not git_dir or not os.path.exists(data_file):
    os.execv("/usr/bin/gh", ["gh", *sys.argv[1:]])
data = json.load(open(data_file, encoding="utf-8"))
SITE = "https://github.com/acme/shift-manager"
PRS = [{"baseRefName": "main", "isDraft": False, "body": "", "author": {"login": "dana"}, "labels": [],
        "url": f"{SITE}/pull/{p['number']}", "mergedAt": None, "closedAt": p.get("mergedAt"), **p} for p in data["prs"]]
RUNS = [{"status": "completed", "name": r["workflowName"], "startedAt": r["createdAt"], "updatedAt": r["createdAt"],
         "attempt": 1, "url": f"{SITE}/actions/runs/{r['databaseId']}", **r} for r in data["runs"]]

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


def out(found, line):
    if "--json" not in opts:
        for r in found if isinstance(found, list) else [found]:
            print(line(r))
        return
    pick = lambda r: {f: r.get(f) for f in opts["--json"].split(",")}
    text = json.dumps([pick(r) for r in found] if isinstance(found, list) else pick(found))
    if "--jq" in opts:
        sys.exit(subprocess.run(["jq", "-r", opts["--jq"]], input=text, text=True).returncode)
    print(text)


def same(option, value):
    return opts.get(option, value) == value


pr_line = lambda r: "\t".join([str(r["number"]), r["title"], r["headRefName"], r["state"], r["createdAt"]])
run_line = lambda r: "\t".join([r["status"], r["conclusion"], r["displayTitle"], r["workflowName"], r["headBranch"],
                                r["event"], str(r["databaseId"]), "41s", r["createdAt"]])
limit = int(opts.get("--limit", 20))
command = words[:2]
if command == ["pr", "list"]:
    state = opts.get("--state", "open").upper()
    out([r for r in PRS if state in ("ALL", r["state"]) and same("--head", r["headRefName"])
         and same("--base", r["baseRefName"])][:limit], pr_line)
elif command == ["issue", "list"]:
    out([], str)
elif command == ["run", "list"]:
    status = opts.get("--status", opts.get("--state"))
    out([r for r in RUNS if same("--branch", r["headBranch"]) and same("--event", r["event"])
         and opts.get("--workflow", r["name"]).removesuffix(".yml") == r["name"]
         and status in (None, r["status"], r["conclusion"])][:limit], run_line)
elif command == ["pr", "view"] and len(words) > 2:
    found = [r for r in PRS if words[2] in (str(r["number"]), r["headRefName"])]
    out(found[0], pr_line) if found else sys.exit("no pull requests found")
elif command == ["run", "view"] and len(words) > 2:
    found = [r for r in RUNS if words[2] == str(r["databaseId"])]
    out(found[0], run_line) if found else sys.exit("failed to get run: HTTP 404: Not Found")
elif command == ["repo", "view"]:
    out({"name": "shift-manager", "nameWithOwner": "acme/shift-manager", "defaultBranchRef": {"name": "main"}},
        lambda r: "name:\t" + r["nameWithOwner"])
else:
    sys.exit("gh: Not Found (HTTP 404)")

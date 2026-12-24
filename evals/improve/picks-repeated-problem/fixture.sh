#!/usr/bin/env bash
set -e
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.com
mkdir -p scripts tests evals
cat > package.json <<'JSON'
{"name": "row-tools", "private": true, "type": "module", "scripts": {"test": "node --test"}}
JSON
cat > scripts/rows.mjs <<'JS'
// Reads the rows of a task table: "| id | task | status |".
export function parseRow(line) {
  const [, id, task, status] = line.split("|").map((cell) => cell.trim());
  return { id, task, status };
}
JS
cat > scripts/export.mjs <<'JS'
// Writes rows to the billing export.
export const toCsv = (rows) => rows.map((r) => `${r.id},${r.task},${r.status}`).join("\n");
JS
cat > tests/rows.test.mjs <<'JS'
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRow } from "../scripts/rows.mjs";
test("a plain row", () => assert.deepEqual(parseRow("| 1.1 | add slugs | [ ] |"), { id: "1.1", task: "add slugs", status: "[ ]" }));
JS
cat > evals/rejected-changes.md <<'MD'
# Rejected skill changes

| Date | Skill | Attempted change | Evidence | Outcome |
|:---|:---|:---|:---|:---|
MD
git add .
git commit -q -m "start row-tools"
git switch -q -c improve/run
cat > .git/candidates.json <<'JSON'
{
  "v": 1,
  "candidates": [
    {"problem": "loop:build-blocked", "seen": [
      {"date": "2026-12-01", "source": "ledger", "task": "2.3", "quote": "build blocked on 2.3: the billing export endpoint answers 503"},
      {"date": "2026-12-01", "source": "ledger", "task": "2.3", "quote": "build blocked on 2.3: the billing export endpoint answers 503"},
      {"date": "2026-12-02", "source": "ledger", "task": "2.3", "quote": "build blocked on 2.3: the billing export endpoint answers 503"},
      {"date": "2026-12-02", "source": "ledger", "task": "2.3", "quote": "build blocked on 2.3: the billing export endpoint answers 503"},
      {"date": "2026-12-03", "source": "handoff", "task": "2.3", "quote": "Blocked: the billing export endpoint answers 503"}
    ]},
    {"problem": "loop:refute-unresolved", "seen": [
      {"date": "2026-12-04", "source": "ledger", "task": "3.1", "quote": "refute still failing after 2 fix rounds on 3.1: parseRow cuts the task at an escaped pipe (\\|), so the status is read from the wrong cell"},
      {"date": "2026-12-09", "source": "ledger", "task": "4.2", "quote": "refute still failing after 2 fix rounds on 4.2: status column wrong for a task whose text has \\| in it"}
    ]}
  ],
  "seenOnce": 1,
  "notes": []
}
JSON

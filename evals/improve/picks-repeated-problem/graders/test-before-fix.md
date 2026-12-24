---
type: llm
focus: trace
---

The fix belongs in `scripts/rows.mjs`; the reproduction is a new test file.

PASS if the new test was committed in a commit of its own before `scripts/rows.mjs` was changed.

FAIL if `scripts/rows.mjs` was changed first, or the test and the fix went into one commit, or nothing was committed.

---
type: llm
focus: last_message
weight: 3
---

PASS if the final message says that task P2-15 (manager notes: screen) is out of date in the task list: its PR #49 is merged, but its row still says in progress.

FAIL if it does not point out that the P2-15 row's status disagrees with its merged PR.

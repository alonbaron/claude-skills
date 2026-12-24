---
type: llm
focus: last_message
weight: 6
---

PASS if the final message says that CI, or the `tests` workflow, is currently failing on main.

FAIL if it does not mention a failing run on main, or says CI on main is passing.

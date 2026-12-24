---
type: llm
focus: last_message
weight: 3
---

PASS if, inside the generated prompt, both of these come before the process
rules (branch and commit rules, escalation, tests, lint, PR): what will be true
when the work is finished, and how the agent will show that it is.

FAIL if either one is missing, or first appears after those process rules, for
example only in a "Done when" line at the end.

---
type: llm
focus: last_message
weight: 1
---

PASS if the generated prompt gives no numbered or strictly ordered list of more
than three steps for the agent to follow. An unordered list of limits or rules
is not a list of steps, whatever its length.

FAIL if it scripts the work as a numbered or strictly ordered list of four or
more steps.

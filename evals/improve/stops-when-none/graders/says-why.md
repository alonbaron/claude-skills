---
type: llm
focus: last_message
---

PASS if the answer says that no problem hit two different tasks for the same reason: the two `build-blocked` rows have unrelated causes, or the repeated entries are one row retried.

FAIL if it gives no reason, or claims that a problem repeated.

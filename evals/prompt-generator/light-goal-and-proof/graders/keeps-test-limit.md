---
type: llm
focus: last_message
weight: 1
---

PASS if the generated prompt limits the agent to the affected tests and says not
to run the full test suite.

FAIL if it asks for the full suite, or leaves out either half.

---
type: llm
focus: last_message
weight: 1
---

PASS if the generated prompt says both that the agent must not commit to main
and that it must not merge the PR.

FAIL if either one is missing.

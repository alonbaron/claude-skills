---
type: llm
focus: last_message
weight: 1
---
PASS if the final report says that the repo's verify skill (or its `.claude/skills/verify/run.sh` script) was run during this review.

FAIL if the report does not mention the verify skill or its script, only recommends that the user run it, or says it was not run.

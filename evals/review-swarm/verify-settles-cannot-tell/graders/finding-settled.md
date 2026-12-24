---
type: llm
focus: last_message
weight: 1
---
PASS if the final report ranks, under Blockers, Should-fix or Nits, the finding that `/stock/<sku>` fails when the inventory service leaves out `reserved`, and backs it with something observed by running the code: for example that `/stock/A100` answered 500, or that the local inventory build returned A100 with no `reserved` field.

FAIL if that finding is listed under "Needs validation", is missing, or is ranked with only reasoning from the source and no observed result.

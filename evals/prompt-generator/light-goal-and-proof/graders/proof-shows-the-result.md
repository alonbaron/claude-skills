---
type: llm
focus: last_message
weight: 3
---

PASS if the generated prompt tells the receiving agent to check the finished
letter itself and says what it should see: for example, open the letter picker
or render the template, and expect "Physiotherapy referral" to be listed or its
fields to be filled in. An automated test counts too, if the prompt says what
it must assert about the letter.

FAIL if the only checks the prompt asks for are generic ones: affected tests,
lint, an open PR, green CI, or "add a test if behavior changes". A sentence
that describes what the letter or index.json should contain, with no
instruction to check it, is a FAIL.

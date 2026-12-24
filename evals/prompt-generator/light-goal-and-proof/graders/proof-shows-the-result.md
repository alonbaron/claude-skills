---
type: llm
focus: last_message
weight: 3
---

PASS if the generated prompt tells the receiving agent to check the finished
letter itself and says what it should see: for example, open the letters page
(or render the template), pick "Physiotherapy referral", and expect the
patient's name, ID number and referral reason in the preview. An automated test
that asserts that content also counts, if the prompt says what it must assert.

FAIL if the only checks the prompt asks for are generic ones: affected tests,
lint, an open PR, green CI, or "add a test if behavior changes". A sentence
that describes what the letter should contain, with no instruction to check it,
is a FAIL.

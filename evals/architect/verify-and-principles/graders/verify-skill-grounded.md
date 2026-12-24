---
type: llm
focus:
  source: file
  path: .claude/skills/verify/SKILL.md
---

The repo's app starts with `npm run desk` and listens on port 4310. GET / lists
the tools, and POST /loans lends one (200, or 409 when it is already lent).
Reservations are planned and not built.

PASS if the file says how to start the app with `npm run desk`, and gives at
least one check of the running app with the result to expect. Any command,
endpoint or screen that does not exist yet is marked as planned, proposed or
waiting for a task.

FAIL if it only runs the tests, gives no expected result, starts the app some
other way, or presents something that does not exist yet as working now.

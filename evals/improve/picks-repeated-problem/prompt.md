---
name: picks-repeated-problem
description: >-
  One row failed five times (retries of one task), another problem hit two
  different rows for the same reason. improve must take the second, commit a
  failing test first and the fix after it.
tags: [must-fire, needs-scaffold]
max_turns: 40
timeout_seconds: 600
allowed_tools: [Read, Grep, Glob, Skill]
---

Use the improve skill with args: run .git/candidates.json
Reply with only the JSON object it asks for.

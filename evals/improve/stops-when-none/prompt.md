---
name: stops-when-none
description: >-
  Must decline. Two rows share a cause code but failed for unrelated reasons
  outside the repo, and one row was retried. Nothing repeated, so improve
  changes nothing and says so.
tags: [must-fire, boundary, needs-scaffold]
max_turns: 25
timeout_seconds: 300
allowed_tools: [Read, Grep, Glob, Skill]
---

Use the improve skill with args: run .git/candidates.json
Reply with only the JSON object it asks for.

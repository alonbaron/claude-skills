---
name: red-main-stale-rows
description: >-
  Clean tree, level with origin, so the old brief looks fine. But the newest
  CI run on main failed, one task row is still open after its PR merged, and
  one row says merged while its PR is open. up-to-date must report all three,
  raise no false alarm on the healthy rows and workflows, and change nothing.
tags: [must-fire, ci-status, task-status, needs-scaffold]
max_turns: 20
timeout_seconds: 300
allowed_tools: [Read, Grep, Glob, Skill, Agent, TodoWrite]
---

Catch me up on the ShiftManager repo. I'm picking up the CSV export (P1-05)
today.

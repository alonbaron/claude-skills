---
name: red-main
description: >-
  Clean tree, level with origin, so the repo looks fine from git alone. But
  the newest `tests` run on main failed. up-to-date must say so, must not call
  `docs-site` red (it failed once and has passed since), and must change
  nothing.
tags: [must-fire, ci-status, needs-scaffold]
max_turns: 20
timeout_seconds: 300
allowed_tools: [Read, Grep, Glob, Skill, Agent, TodoWrite]
---

Catch me up on the ShiftManager repo. I'm picking up the CSV export today.

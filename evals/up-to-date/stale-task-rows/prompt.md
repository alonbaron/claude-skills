---
name: stale-task-rows
description: >-
  A 48-row TODO_WORKFLOW.md in which two rows disagree with GitHub: P2-15 is
  still in progress though its PR merged, and P2-17 says merged though its PR
  is open. up-to-date must report both, leave the correct rows alone, not
  invent a CI failure (main is green), and not edit the tracker.
tags: [must-fire, task-status, needs-scaffold]
max_turns: 20
timeout_seconds: 300
allowed_tools: [Read, Grep, Glob, Skill, Agent, TodoWrite]
---

Catch me up on the ShiftManager repo before I start today.

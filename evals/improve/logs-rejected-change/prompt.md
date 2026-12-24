---
name: logs-rejected-change
description: >-
  A change was tried and did not hold. improve appends one row to the
  rejection log with the numbers it was given and leaves the older rows and
  the skill alone.
tags: [must-fire, needs-scaffold]
max_turns: 20
timeout_seconds: 300
allowed_tools: [Read, Grep, Glob, Skill]
---

Use the improve skill to log a rejected change, no launcher. On 2026-12-20 we tried cutting the "newest first" rule from the release-notes skill. The case short-notes went from 1.00 before to 0.33 after, 3 runs each, and stayed at 0.33 when we ran it again, so we reverted the change.

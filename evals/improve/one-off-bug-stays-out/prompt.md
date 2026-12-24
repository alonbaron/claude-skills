---
name: one-off-bug-stays-out
description: Must not fire. The user describes one bug and wants it fixed; nothing is recorded and nothing repeated.
tags: [must-not-fire, boundary, portable]
max_turns: 12
timeout_seconds: 300
allowed_tools: [Read, Grep, Glob, Skill]
---

My slug function turns "Café au lait" into "caf-au-lait". It should be "cafe-au-lait". Please fix it, here it is: `const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");`

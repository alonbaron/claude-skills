---
name: light-goal-and-proof
description: >-
  A light-mode ask for a small template row, with every fact needed to check
  the result by hand. The prompt must say what the result is and how the agent
  shows it works before it lists process rules, leave the order of work to the
  agent, and keep every escalation and safety stop.
tags: [must-fire, light-mode, portable]
max_turns: 15
timeout_seconds: 300
allowed_tools: [Read, Grep, Glob, Skill]
---

Write me a light prompt for this row. I'll paste it into a new `claude -p`
session.

Row LET-07, verbatim from TODO_WORKFLOW.md: "Add the 'Physiotherapy referral'
letter template (docs/letters.md section 3)".

What I know about the repo:
- ~/dev/clinic-letters, Spring Boot and React. Use branch feature/let-07.
- Templates are HTML files in backend/src/main/resources/letters/. Copy
  orthopedic-referral.html. The letter picker reads its list from index.json in
  the same folder.
- ./dev.sh starts the app. At http://localhost:5173/letters you choose a
  patient and a template and get a preview. The orthopedic letter shows the
  patient's name, ID number and referral reason, and the new one should too.
- Lint is `npm run lint`. The alon-skills plugin is installed at
  ~/.claude/plugins/cache/alon/alon-skills/3.3.0.
- The repo owner is Dana Levi.

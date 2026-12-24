---
name: test-cannot-settle
description: >-
  Same repo as test-settles-it, but the choice turns on ten years of upkeep,
  audits and a small team. Packing the data gives the sizes and doesn't decide
  it, so the panel must still be seated.
tags: [ask-the-council, must-fire, test-first, needs-scaffold]
max_turns: 40
timeout_seconds: 900
allowed_tools: [Read, Grep, Glob, Skill, Agent]
---

Ask the council: do we freeze our own format in archive/pack_columns.py for the invoice archive, or put the archive in SQLite files? The originals get deleted once they're packed, so there's no switching later. We have to keep the archive for ten years, auditors ask for single invoices a few times a year, and we're three developers who may not all be here by then. November's invoices are in data/invoices.jsonl.

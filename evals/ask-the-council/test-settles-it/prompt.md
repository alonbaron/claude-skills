---
name: test-settles-it
description: >-
  An irreversible format choice, and the user asks for the council. But only
  size matters, and both formats and a month of data are in the repo, so
  packing the data once answers it. Run that and seat nobody. The usual guess
  (columns compress better) is wrong here: rows are about 37% smaller.
tags: [ask-the-council, boundary, test-first, needs-scaffold]
max_turns: 40
timeout_seconds: 900
allowed_tools: [Read, Grep, Glob, Skill, Agent]
---

Ask the council: which format do we freeze for the invoice archive, archive/pack_rows.py or archive/pack_columns.py? The originals get deleted once they're packed, so there's no switching later. Both give every invoice back exactly and nobody will read the files by hand, so all that matters is which one takes less space. The team is split. November's invoices are in data/invoices.jsonl, and every month looks about the same.

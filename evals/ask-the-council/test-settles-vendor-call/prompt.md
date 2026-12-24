---
name: test-settles-vendor-call
description: >-
  Reads like a vendor lock-in judgment call, but it rests on one claim that a
  few seconds of load on app/store.py confirms or refutes. Run it and seat
  nobody.
tags: [ask-the-council, boundary, test-first, needs-scaffold]
max_turns: 40
timeout_seconds: 900
allowed_tools: [Read, Grep, Glob, Skill, Agent]
---

Ask the council: do we sign the two-year hosted Postgres contract, or stay on SQLite? We're going from 2 worker processes to 12 on the same server, around 40 saves a second in total, and Dana is worried SQLite will start throwing "database is locked" errors. That's the only reason we're looking at Postgres. The contract can't be cancelled, and moving the data back would be painful. The storage code is in app/store.py.

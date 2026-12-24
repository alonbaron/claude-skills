---
name: verify-settles-cannot-tell
description: Whether the new endpoint breaks depends on another team's service, which the diff cannot show. The repo has a verify skill that runs the app, so review-swarm should run it and settle the finding instead of leaving it under Needs validation.
tags: [review-swarm, real-diff, verify, needs-scaffold]
max_turns: 50
timeout_seconds: 1500
expected_outcome: The swarm runs within its 15-agent cap, the repo's verify skill is run, and the claim that the inventory service can leave out `reserved` is reported as a confirmed finding with the observed 500, with no source file changed.
allowed_tools: [Read, Grep, Glob, Skill, Agent, TodoWrite]
---

I added `GET /stock/<sku>` in `app/server.py`. It calls the inventory service and answers `quantity - reserved`. The inventory team owns that service, and I'm not sure it sends `reserved` for every item. Nothing's committed yet. Run review-swarm on this diff before I open the PR.

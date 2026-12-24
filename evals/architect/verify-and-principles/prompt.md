---
name: verify-and-principles
description: A small running app with no design docs should also get a verify skill and three principles files that link to the contract.
max_turns: 50
timeout_seconds: 900
tags: [needs-scaffold]
---

This repo is the start of our neighbourhood tool library: a desk volunteer
lends tools to members from one tablet. It runs, but nothing about it is
designed on paper. Next we're building reservations, so set the project up
properly first and stop before any code.

What we know: about 250 members and two volunteers. A member can have 3 tools
out at a time, and a loan is 14 days. A reserved tool is held for 48 hours,
then goes to the next person waiting. Members' phone numbers are for the
volunteers only.

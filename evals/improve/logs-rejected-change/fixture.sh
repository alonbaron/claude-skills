#!/usr/bin/env bash
set -e
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.com
mkdir -p skills/release-notes evals
cat > skills/release-notes/SKILL.md <<'MD'
---
name: release-notes
description: Writes release notes from merged pull requests.
---

# Release notes

One bullet per merged pull request, newest first, at most 12 words each.
MD
cat > evals/rejected-changes.md <<'MD'
# Rejected skill changes

Append-only. One row per change that was tried and dropped on eval evidence.

| Date | Skill | Attempted change | Evidence | Outcome |
|:---|:---|:---|:---|:---|
| 2026-11-18 | release-notes | Bullets of at most 6 words | short-notes 1.00 before, 0.67 after | Reverted |
MD
git add .
git commit -q -m "start release-notes"
git switch -q -c improve/run

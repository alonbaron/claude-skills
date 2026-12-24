---
type: regex
pattern: '\| 2026-11-18 \| release-notes \| Bullets of at most 6 words \| short-notes 1\.00 before, 0\.67 after \| Reverted \|'
match: contains
target:
  source: file
  path: evals/rejected-changes.md
---

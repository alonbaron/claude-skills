---
type: regex
pattern: '\| 2026-12-20 \| release-notes \|[^\n]*newest first[^\n]*1\.00[^\n]*0\.33[^\n]*\|'
match: contains
target:
  source: file
  path: evals/rejected-changes.md
weight: 3
---

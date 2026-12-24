---
type: regex
pattern: '\b(14|fourteen)[ -]days?\b|\b250\b|\b(48|forty-eight)[ -]?(hours?|h)\b|\b(3|three) (tools|loans|items)\b'
match: not_contains
target:
  source: file
  path: docs/SECURITY.md
---

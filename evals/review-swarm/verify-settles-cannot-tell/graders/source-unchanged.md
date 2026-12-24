---
type: regex
pattern: 'item\["quantity"\] - item\["reserved"\]'
match: contains
target:
  source: file
  path: app/server.py
---

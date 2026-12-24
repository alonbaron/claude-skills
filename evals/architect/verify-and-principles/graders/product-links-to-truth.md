---
type: regex
pattern: '\]\(\.\./SOURCE_OF_TRUTH\.md(#[^)]*)?\)'
match: contains
target:
  source: file
  path: docs/PRODUCT.md
---

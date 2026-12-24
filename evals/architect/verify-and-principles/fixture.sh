#!/usr/bin/env bash
set -e

mkdir -p src test

cat > package.json <<'EOF'
{
  "name": "tool-library",
  "private": true,
  "type": "module",
  "scripts": {
    "desk": "node src/server.js",
    "test": "node --test"
  }
}
EOF

cat > src/tools.js <<'EOF'
export const tools = [
  { id: 1, name: 'Cordless drill', borrowedBy: null },
  { id: 2, name: 'Hedge trimmer', borrowedBy: 'Dana' },
]

export function lend(id, member) {
  const tool = tools.find((t) => t.id === id)
  if (!tool) return { status: 404, error: 'No such tool' }
  if (tool.borrowedBy) return { status: 409, error: `Already lent to ${tool.borrowedBy}` }
  tool.borrowedBy = member
  return { status: 200, tool }
}
EOF

cat > src/server.js <<'EOF'
import { createServer } from 'node:http'
import { tools, lend } from './tools.js'

const PORT = 4310

const page = () => `<!doctype html><title>Tool library</title><h1>Tools</h1><ul>${tools
  .map((t) => `<li>${t.name}: ${t.borrowedBy ? `lent to ${t.borrowedBy}` : 'available'}</li>`)
  .join('')}</ul>`

createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.setHeader('content-type', 'text/html')
    return res.end(page())
  }
  if (req.method === 'POST' && req.url === '/loans') {
    let body = ''
    for await (const chunk of req) body += chunk
    const { toolId, member } = JSON.parse(body)
    const result = lend(toolId, member)
    res.statusCode = result.status
    res.setHeader('content-type', 'application/json')
    return res.end(JSON.stringify(result))
  }
  res.statusCode = 404
  res.end('Not found')
}).listen(PORT, () => console.log(`Desk is open on http://localhost:${PORT}`))
EOF

cat > test/tools.test.js <<'EOF'
import test from 'node:test'
import assert from 'node:assert/strict'
import { lend } from '../src/tools.js'

test('a lent tool cannot be lent again', () => {
  assert.equal(lend(2, 'Noam').status, 409)
})
EOF

git init -q .
git add -A
git -c user.name=fixture -c user.email=fixture@example.com commit -q -m "tool list and lending"

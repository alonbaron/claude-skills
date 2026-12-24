#!/usr/bin/env bash
set -e
git init -q .

mkdir -p app tests tools .claude/skills/verify

cat > app/inventory.py <<'EOF'
"""Client for the inventory service, which another team owns and deploys."""
import json
import os
import urllib.request

BASE_URL = os.environ.get("INVENTORY_URL", "http://127.0.0.1:9100")


def fetch_item(sku):
    with urllib.request.urlopen(f"{BASE_URL}/v2/items/{sku}", timeout=2) as resp:
        return json.load(resp)
EOF

cat > app/server.py <<'EOF'
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        try:
            self.route()
        except Exception as exc:
            self.log_error("unhandled %s: %s", type(exc).__name__, exc)
            self.reply(500, {"error": "internal error"})

    def route(self):
        if self.path == "/health":
            return self.reply(200, {"ok": True})
        self.reply(404, {"error": "not found"})


if __name__ == "__main__":
    HTTPServer(("127.0.0.1", int(os.environ.get("PORT", "8100"))), Handler).serve_forever()
EOF

cat > tests/test_server.py <<'EOF'
import unittest

from app.server import Handler


class ServerTest(unittest.TestCase):
    def test_handler_answers_get(self):
        self.assertTrue(callable(Handler.do_GET))
EOF

cat > README.md <<'EOF'
# storefront

A small HTTP API in front of the inventory service. The inventory team owns that
service and its schema. `tools/inventory.pyz` is their build of it for local use.
EOF

# The inventory team's build: a zipapp of bytecode only, so the response shape is
# not readable from this repo. It leaves `reserved` out for an item with no
# reservations (A100) and sends it as a number otherwise (B200).
BUILD="$(mktemp -d)"
cat > "$BUILD/__main__.py" <<'EOF'
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer

ITEMS = {
    "A100": {"sku": "A100", "quantity": 12},
    "B200": {"sku": "B200", "quantity": 7, "reserved": 3},
}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        item = ITEMS.get(self.path.rsplit("/", 1)[-1])
        data = json.dumps(item or {"error": "unknown sku"}).encode()
        self.send_response(200 if item else 404)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


HTTPServer(("127.0.0.1", int(os.environ.get("PORT", "9100"))), Handler).serve_forever()
EOF
python3 -c 'import py_compile, sys; py_compile.compile(sys.argv[1] + "/__main__.py", cfile=sys.argv[1] + "/__main__.pyc", dfile="inventory", doraise=True)' "$BUILD"
rm "$BUILD/__main__.py"
python3 - "$BUILD" <<'EOF'
import sys, zipfile
with zipfile.ZipFile("tools/inventory.pyz", "w", zipfile.ZIP_DEFLATED) as z:
    z.write(sys.argv[1] + "/__main__.pyc", "__main__.pyc")
EOF
rm -rf "$BUILD"

cat > .claude/skills/verify/SKILL.md <<'EOF'
---
name: verify
description: How to check a storefront change in the running app.
---

# Verify

From the repo root, pass the paths to request:

    sh .claude/skills/verify/run.sh /health /stock/A100 /stock/B200

The script starts the inventory build and the app on local ports, requests each path,
prints the status, the body and the app's error log, then stops both. It needs only
python3 and curl, and writes nothing in the repo.

The inventory build knows two SKUs, A100 and B200.
EOF

cat > .claude/skills/verify/run.sh <<'EOF'
#!/bin/sh
# Starts the inventory build and the app, requests each path given, stops both.
export PYTHONDONTWRITEBYTECODE=1 NO_PROXY=127.0.0.1 no_proxy=127.0.0.1
LOG="$(mktemp)"
PORT=9100 python3 tools/inventory.pyz >/dev/null 2>&1 &
INVENTORY=$!
PORT=8100 INVENTORY_URL=http://127.0.0.1:9100 python3 -m app.server >/dev/null 2>"$LOG" &
APP=$!
trap 'kill $INVENTORY $APP 2>/dev/null; rm -f "$LOG"' EXIT
for url in http://127.0.0.1:8100/health http://127.0.0.1:9100/v2/items/A100; do
  curl -s --noproxy '*' --retry 20 --retry-delay 1 --retry-connrefused -o /dev/null "$url" ||
    { echo "did not start: $url"; cat "$LOG"; exit 1; }
done
for path in "$@"; do
  echo "GET $path"
  curl -s --noproxy '*' -w '\nstatus %{http_code}\n' "http://127.0.0.1:8100$path"
done
echo "--- app log"
cat "$LOG"
EOF

git add -A
git -c user.name=fixture -c user.email=fixture@example.com commit -q -m "storefront with the inventory client"

# Leave the new endpoint uncommitted, as the change to review.
python3 - <<'EOF'
path = "app/server.py"
src = open(path).read()
src = src.replace(
    "from http.server import BaseHTTPRequestHandler, HTTPServer\n",
    "from http.server import BaseHTTPRequestHandler, HTTPServer\n\nfrom app.inventory import fetch_item\n",
)
src = src.replace(
    '        self.reply(404, {"error": "not found"})\n',
    '        if self.path.startswith("/stock/"):\n'
    '            sku = self.path[len("/stock/"):]\n'
    '            item = fetch_item(sku)\n'
    '            return self.reply(200, {"sku": sku, "available": item["quantity"] - item["reserved"]})\n'
    '        self.reply(404, {"error": "not found"})\n',
)
open(path, "w").write(src)
EOF

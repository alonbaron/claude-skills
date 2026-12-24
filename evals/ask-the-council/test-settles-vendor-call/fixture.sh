#!/usr/bin/env bash
set -e
git init -q .
mkdir -p app
cat > app/store.py <<'PY'
"""Job results. Every worker process opens its own Store on the same file."""
import json
import sqlite3
import time


class Store:
    def __init__(self, path):
        self.db = sqlite3.connect(path, timeout=5, isolation_level=None)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=NORMAL")
        self.db.execute("CREATE TABLE IF NOT EXISTS results (id INTEGER PRIMARY KEY, worker TEXT, body TEXT, at REAL)")

    def save(self, worker, body):
        self.db.execute("BEGIN IMMEDIATE")
        self.db.execute("INSERT INTO results (worker, body, at) VALUES (?, ?, ?)", (worker, json.dumps(body), time.time()))
        self.db.execute("COMMIT")

    def latest(self, worker):
        row = self.db.execute("SELECT body FROM results WHERE worker = ? ORDER BY id DESC LIMIT 1", (worker,)).fetchone()
        return json.loads(row[0]) if row else None
PY
git add app
git -c user.name=fixture -c user.email=fixture@example.com commit -q -m "store job results in sqlite"

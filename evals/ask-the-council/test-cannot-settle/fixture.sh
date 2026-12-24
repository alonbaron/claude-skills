#!/usr/bin/env bash
set -e
git init -q .
mkdir -p archive data
cat > archive/pack_rows.py <<'PY'
"""Row archive: every invoice as one JSON line, the whole month compressed together."""
import json
import lzma


def pack(invoices):
    text = "\n".join(json.dumps(i, separators=(",", ":")) for i in invoices)
    return lzma.compress(text.encode(), preset=9)


def unpack(blob):
    return [json.loads(line) for line in lzma.decompress(blob).decode().split("\n")]
PY
cat > archive/pack_columns.py <<'PY'
"""Column archive: one compressed block per field, so similar values sit together."""
import json
import struct
import zlib


def pack(invoices):
    names = list(invoices[0])
    blocks = [zlib.compress(json.dumps([i[n] for i in invoices], separators=(",", ":")).encode(), 9) for n in names]
    head = json.dumps([[n, len(b)] for n, b in zip(names, blocks)]).encode()
    return struct.pack("<I", len(head)) + head + b"".join(blocks)


def unpack(blob):
    size = struct.unpack_from("<I", blob)[0]
    at, columns = 4 + size, {}
    for name, length in json.loads(blob[4:at]):
        columns[name] = json.loads(zlib.decompress(blob[at:at + length]))
        at += length
    return [dict(zip(columns, values)) for values in zip(*columns.values())]
PY
python3 - <<'PY'
import hashlib
import json
import random

r = random.Random(7)
customers = []
for n in range(900):
    tag = hashlib.sha256(str(n).encode()).hexdigest()
    customers.append({"customer": f"cus_{tag[:14]}", "vat_id": f"IL{int(tag[14:22], 16) % 10**9:09d}",
                      "iban": f"IL{int(tag[22:40], 16) % 10**21:021d}", "email": f"billing@{tag[40:50]}.example"})
with open("data/invoices.jsonl", "w") as out:
    for n in range(6000):
        c = r.choice(customers)
        net = r.randrange(900, 450000)
        out.write(json.dumps({"number": 20260000 + n, "issued": f"2026-11-{1 + n // 200:02d}", **c,
                              "net_cents": net, "vat_cents": round(net * 0.18), "currency": "ILS",
                              "status": r.choice(["paid", "paid", "paid", "open", "void"])}) + "\n")
PY
git add archive data
git -c user.name=fixture -c user.email=fixture@example.com commit -q -m "two archive formats and a month of invoices"

#!/usr/bin/env node
// What `improve.mjs collect` says about a row that stopped with its refute still failing: the findings that were still
// blocking, bounded and masked, and covered by the publish check. No Claude calls, no network.
//   node --test tests/improve-refute-findings.test.mjs

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as improve from "../scripts/improve.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "alon-skills-improve-findings-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const at = new Date().toISOString();
const STOP = "refute still failing after 2 fix rounds on";
const finding = (issue, more = {}) => ({ file: "src/export.js", line: 12, issue, fix: "a fix", ...more });
const refute = (task, round, blocking, lens = "correctness") => ({ stage: "refute", label: `refute:${lens}:${task}:r${round}`, outcome: blocking?.length ? "fail" : "ok", result: { verdict: blocking?.length ? "fail" : "pass", blocking } });
const arbiter = (task, ...keys) => ({ stage: "arbiter", label: `arbiter:${task}`, outcome: "ok", result: { rulings: keys.map((key) => ({ key, ruling: "dismissed", reason: "r" })) } });
const close = (task) => ({ stage: "close", label: `close:${task}`, outcome: "ok", result: { ok: true } });

/** A repo whose loop stopped once per entry of `rows`: {task: its stages}, or {task: {stages, reason}}. */
let n = 0;
function fixture(rows) {
  const repo = join(tmp, `case-${++n}`);
  const runs = join(repo, ".claude", "scratch", "build-loop", "runs");
  mkdirSync(runs, { recursive: true });
  Object.entries(rows).forEach(([task, row], i) => {
    const { stages, reason = `${STOP} ${task}` } = Array.isArray(row) ? { stages: row } : row;
    writeFileSync(join(runs, `r${i}.jsonl`), [
      { type: "run", at, id: `r${i}` },
      ...stages.map((s, k) => ({ type: "stage", at, session: 1, key: `k${k}`, startedAt: at, ...s })),
      { type: "session", at, session: 1, task, startedAt: at, usd: 1, outcome: "stopped", reason },
      { type: "run-end", at, outcome: "done", usd: 1 },
    ].map((r) => JSON.stringify(r)).join("\n"));
  });
  return repo;
}
function collect(repo) {
  const r = spawnSync(process.execPath, [join(root, "scripts", "improve.mjs"), "collect", "--repo", repo, "--no-transcripts"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
/** The quote of row 1.1, next to a second row that stopped the same way. */
const quoteOf = (row) => {
  const { candidates } = collect(fixture({ 1.1: row, 2.1: [refute("2.1", 3, [finding("another problem")])] }));
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].seen.length, 2);
  return candidates[0].seen.find((s) => s.quote.includes("1.1")).quote;
};

test("a stop shows the findings of its last round, by lens and place, and not the ones before", () => {
  const q = quoteOf([
    refute("1.1", 2, [finding("an old problem that was fixed")]),
    refute("1.1", 3, [finding("the export drops a column")]),
    refute("1.1", 3, [finding("no test covers the empty sheet", { file: "tests/export.test.js", line: null })], "acceptance"),
    refute("1.1", 3, [], "invariants"),
    close("1.1"),
  ]);
  assert.match(q, /^refute still failing after 2 fix rounds on 1\.1\. Still blocking \(2\): /);
  assert.match(q, /\[correctness\] src\/export\.js:12 the export drops a column/);
  assert.match(q, /\[acceptance\] tests\/export\.test\.js no test covers the empty sheet/);
  assert.ok(!q.includes("old problem"), q);
});

test("findings the loop did not count are left out: dismissed, repeated by a second lens, or with no file", () => {
  const q = quoteOf([
    refute("1.1", 2, [finding("dismissed a round ago", { line: 5 })]),
    arbiter("1.1", "src/export.js:5"),
    refute("1.1", 3, [finding("dismissed a round ago", { line: 5 }), finding("dismissed just now", { line: 7 }), finding("the row is still open")]),
    refute("1.1", 3, [finding("the row is still open"), finding("nowhere", { file: "unknown" })], "adversary"),
    arbiter("1.1", "src/export.js:7"),
  ]);
  assert.match(q, /Still blocking \(1\): \[correctness\] src\/export\.js:12 the row is still open$/);
});

test("a stop with another reason shows them when its last stage is a failed refute, and only then", () => {
  const reason = "3 tests failed on it";
  const { candidates } = collect(fixture({
    1.1: { stages: [refute("1.1", 1, [finding("the export drops a column")])], reason },
    2.1: { stages: [refute("2.1", 1, [finding("fixed since then")]), close("2.1")], reason },
  }));
  assert.equal(candidates[0].problem, "loop:tests-failed");
  const quotes = candidates[0].seen.map((s) => s.quote).sort();
  assert.equal(quotes[0], reason);
  assert.match(quotes[1], /the export drops a column/);
});

test("a lens that passes after the one that failed does not hide the failure", () => {
  const reason = "3 tests failed on it";
  const row = (task) => ({ stages: [refute(task, 1, [finding("the export drops a column")]), refute(task, 1, [], "acceptance")], reason });
  const { candidates } = collect(fixture({ 1.1: row("1.1"), 2.1: row("2.1") }));
  for (const s of candidates[0].seen) assert.match(s.quote, /the export drops a column/);
});

test("lenses that failed without citing anything are named", () => {
  const uncited = (lens) => ({ ...refute("1.1", 3, [], lens), outcome: "fail", result: { verdict: "fail", blocking: [] } });
  assert.match(quoteOf([uncited("correctness"), uncited("security")]), /Still blocking \(1\): \[correctness, security\] failed without a cited finding$/);
});

test("a row that stopped twice shows its newest stop", () => {
  const quote = (text, raw) => ({ problem: "loop:refute-unresolved", key: "a", at, source: "ledger", quote: text, ...(raw ? { raw: [] } : {}) });
  const { candidates } = improve.repeated([quote("older", true), quote("newer", true), quote("a second source"), { ...quote("other", true), key: "b" }]);
  assert.deepEqual(candidates[0].seen.map((s) => s.quote), ["newer", "other"]);
});

test("a long path keeps its file name", () => {
  const q = quoteOf([refute("1.1", 3, [finding("a problem in the sender", { file: `src/${"deep/".repeat(20)}sender.js` })])]);
  assert.match(q, /\[correctness\] ….*deep\/sender\.js:12 a problem/);
});

test("long findings are cut, many are counted, and the whole quote stays bounded", () => {
  const q = quoteOf([refute("1.1", 3, Array.from({ length: 9 }, (_, i) => finding(`problem ${i} ${"goes on ".repeat(200)}`, { line: i + 1, file: `src/${"deep/".repeat(60)}x.js` })))]);
  assert.match(q, /Still blocking \(9\): /);
  assert.match(q, /problem 0 goes on/);
  assert.match(q, /…/);
  assert.match(q, /\+5 more$/);
  assert.ok(q.length <= 1600, `${q.length} characters`);
  assert.ok(q.length > 300, "the 300-character limit of other quotes does not cut the findings off");
});

test("a cut never leaves half of a masked part behind", () => {
  for (let pad = 190; pad <= 250; pad += 6) {
    const q = quoteOf([refute("1.1", 3, [finding(`${"b ".repeat(pad / 2)}\`clientTotal(rows)\` and dana.levi@corp.example.invalid`)])]);
    assert.match(q, /Still blocking \(1\): .* b b b/);
    assert.doesNotMatch(q, /client|dana|corp/, `padding ${pad}`);
  }
});

test("a huge finding does not hang the collector", { timeout: 20000 }, () => {
  const { doc } = improve.collect({ ...improve.parse(["collect", "--repo", fixture({
    1.1: [refute("1.1", 3, ["a".repeat(20000), "1 ".repeat(10000), "'a ".repeat(7000), "a@".repeat(10000)].map((x, line) => finding(x, { line })))],
    2.1: [refute("2.1", 3, [finding("another problem")])],
  })]), transcripts: false });
  assert.ok(doc.candidates[0].seen.every((s) => s.quote.length <= 1600));
});

test("addresses, logins, code, quoted data, numbers and diffs do not leave the ledger", () => {
  const token = `ghp_${"a1".repeat(12)}`;
  const secrets = {
    "an address": ["mail to dana.levi@corp.example.invalid fails", "dana"],
    "a login token": [`the log prints ${token} in full`, "ghp"],
    "a login token of plain words": [`the log prints sk-${"ab-cd-".repeat(4)}ef in full`, "ab-cd"],
    "a link": ["it posts to https://crm.corp.example.invalid/leads?id=7 twice", "corp"],
    "an absolute path": ["the build in /home/dana/private-crm/src fails", "dana|private"],
    "inline code": ["the call `rows.filter(isPaid)` is wrong", "filter"],
    "an open code mark": ["the call `rows.filter(isPaid) is wrong", "filter"],
    "a code block": ["it runs this every time\n```js\nconst total = rows\n```\nand fails", "total"],
    "bare code": ["it sets leads.phone_hmac=null and calls promoteRun(id) there", "phone|promote|hmac"],
    "double quotes": ['the row shows "Dana Levi" twice', "Dana"],
    "curly quotes": ["the row shows “Dana Levi” twice", "Dana"],
    "single quotes": ["the row shows 'Dana isn't here' twice", "Dana"],
    "an unclosed quote": ["the row shows 'Dana Levi owes money", "Dana"],
    "escaped quotes": ['the cell "note \\"Dana Levi owes\\" end" is cut', "Dana|owes"],
    "other quote marks": ["the rows ‘Dana A’ and «Dana B» and „Dana C“ and ״דנה לוי״ fail", "Dana|דנה"],
    "double backticks": ["the helper ``return rows for Dana`` is wrong", "Dana|return"],
    "a tilde fence": ["the helper ~~~ return rows for Dana ~~~ is wrong", "Dana|return"],
    "an indented diff line": ["the sum has changed since\n    -  return paid rows\n> + return all rows", "return"],
    "a query": ["the query SELECT name, phone FROM leads WHERE city LIKE Haifa is slow", "phone|leads|Haifa"],
    "a path up and out": ["the import of ../private-crm/src and ./home/dana/x fails", "private|dana"],
    "a UUID": ["the row 8f3a9c2e-1b4d-4e7a-9c1f-2a6b5d8e0f11 is shown", "8f3a|1b4d"],
    "a phone with slashes": ["the lead 054/123/4567 or 054–123–4567 is shown", "4567|123"],
    "an ID number": ["the lead 054-123 4567 is shown", "4567|123"],
    "a raw diff": ["the sum has changed since\n--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-old total\n+new total\n context line", "total|context"],
    "a loose diff line": ["the sum has changed since\n+new total\nand fails", "total"],
  };
  for (const [name, [issue, gone]] of Object.entries(secrets)) {
    const q = quoteOf([refute("1.1", 3, [finding(`one problem in this report: ${issue}`)])]);
    assert.match(q, /Still blocking \(1\): \[correctness\] src\/export\.js:12 one problem in this report: /, `${name}: the rest is kept: ${q}`);
    assert.doesNotMatch(q, new RegExp(gone), `${name}: ${q}`);
  }
  const odd = quoteOf([refute("1.1", 3, [finding("a problem", { file: "dana.levi@corp.example.invalid" }), finding("b problem", { file: `x\n${token}` })])]);
  assert.doesNotMatch(odd, /dana|ghp/, "the file field is masked too");
  assert.doesNotMatch(quoteOf([refute("1.1", 3, [finding("a problem", { file: "/home/dana/x.js" })])]), /dana/);
  const reason = quoteOf({ stages: [refute("1.1", 3, [finding("a problem")])], reason: `${STOP} 1.1 for dana.levi@corp.example.invalid` });
  assert.doesNotMatch(reason, /dana/, "and so is the reason in front of the findings");
  assert.equal(quoteOf([refute("1.1", 3, [finding("the reviewers' note and the row's test don't agree")])]).split(":12 ")[1], "the reviewers' note and the row's test don't agree", "plain words are left alone");
});

test("a finding about a login, and one too short for the publish check, show only the place", () => {
  for (const issue of ["the seed uses password hunter2 for all", "pwd: hunter2 is in the config", "the bearer hunter2 is printed in full", "credentials are hunter2 and hunter3 there", "Northwind Dental missing"])
    assert.match(quoteOf([refute("1.1", 3, [finding(issue)])]), /Still blocking \(1\): \[correctness\] src\/export\.js:12$/, issue);
  for (const file of ["../private-crm/x.js", "home/dana/x.js", "data/0541234567.json", "a/8f3a9c2e-1b4d-4e7a-9c1f-2a6b5d8e0f11/x.js"])
    assert.match(quoteOf([refute("1.1", 3, [finding("it drops the last column", { file })])]), /\[correctness\] \[…\]:12 it drops/, file);
});

test("missing or broken findings leave the stop reason, and no crash", () => {
  const plain = `${STOP} 1.1`;
  for (const stages of [
    [],
    [refute("1.1", 3, [])],
    [refute("1.1", 3, undefined)],
    [refute("1.1", 3, "text")],
    [refute("1.1", 3, [null, 7, "text", {}, { file: "src/x.js" }, { issue: "no file" }])],
    [{ ...refute("1.1", 3, []), result: null, outcome: "empty" }],
    [refute("1.1", 2, [finding("an old problem")]), refute("1.1", 3, [])],
    [refute("1.1", 3, [finding("dismissed")]), { ...arbiter("1.1"), result: null }, arbiter("1.1", "src/export.js:12")],
  ])
    assert.equal(quoteOf(stages), plain, JSON.stringify(stages));
});

test("the publish check covers what was shown and the full text behind it", () => {
  const issue = `the northern clinic export loses every second column ${"and more ".repeat(60)}because the splitter treats each pipe as a border, see \`cells(row)\``;
  const repo = fixture({ 1.1: [refute("1.1", 3, [finding(issue), finding("Northern clinic loses columns", { line: 3, file: "clients/dana/export.js" })])], 2.1: [refute("2.1", 3, [finding("another problem")])] });
  const { doc, secrets } = improve.collect({ ...improve.parse(["collect", "--repo", repo]), transcripts: false });
  const quote = doc.candidates[0].seen.map((s) => s.quote).find((x) => x.includes("northern"));
  assert.match(improve.leak(`fix: ${quote}`, secrets), /copied/);
  assert.match(improve.leak("The northern clinic export loses every second column.", secrets), /copied/);
  assert.match(improve.leak("It broke because the splitter treats each pipe as a border.", secrets), /copied/, "the part that was cut off");
  assert.match(improve.leak("a northern clinic loses columns here", secrets), /copied/, "a short finding as a whole");
  assert.match(improve.leak("Fixed clients/dana/export.js handling.", secrets), /copied/, "a short path");
  assert.equal(improve.leak("Fixed clients/dana/export.js handling.", secrets, "clients/dana/export.js"), null, "unless the repo has that file");
  assert.equal(improve.leak("Split only on a bare pipe.", secrets), null);
  assert.ok(!JSON.stringify(doc).includes("splitter"), "the full text is for the check only");
});

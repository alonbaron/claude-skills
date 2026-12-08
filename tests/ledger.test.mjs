#!/usr/bin/env node
// The harness Phase 3 exit check: the tracker reads the run ledger instead of the internal journal.
// No Claude calls, no network beyond 127.0.0.1.   node tests/ledger.test.mjs
//
// Part 1 runs scripts/autobuild.mjs against a stand-in `claude` that leaves a Workflow run on disk the way Claude Code
//        does (journal.jsonl, agent-<id>.jsonl, agent-<id>.meta.json) and checks the ledger the driver wrote.
// Part 2 runs "ledger.mjs report" over those runs: which stage each stopped session stopped at.
// Part 3 runs "ledger.mjs export": the spans are valid OTLP/JSON and reach an OTLP/HTTP receiver.
// Part 4 runs scripts/tracker.mjs: it draws a run from the ledger with no ~/.claude to read, and prefers the ledger
//        when a journal is there too.

import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const autobuild = join(root, "scripts", "autobuild.mjs");
const ledgerCli = join(root, "scripts", "ledger.mjs");
const tracker = join(root, "scripts", "tracker.mjs");
const tmp = mkdtempSync(join(tmpdir(), "alon-skills-ledger-"));
process.on("exit", () => {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
});
let failures = 0;
const check = (ok, line) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${line}`);
};

// ---------- fixture: a stand-in claude that writes a Workflow run, then the result document ----------
const home = join(tmp, "home");
const bin = join(tmp, "bin");
mkdirSync(home);
mkdirSync(bin);
const stub = join(bin, "claude-stub.mjs");
writeFileSync(
  stub,
  `import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
readFileSync(0, "utf8"); // the driver's prompt
const plan = JSON.parse(process.env.STUB_PLAN || "{}");
const args = process.argv.slice(2);
const b = args.indexOf("--max-budget-usd");
const budget = b >= 0 ? Number(args[b + 1]) : null;
const line = (o) => JSON.stringify(o) + "\\n";
if ((plan.stages || []).length) {
  const slug = process.env.STUB_REPO.replace(/[^A-Za-z0-9]/g, "-");
  const dir = join(process.env.STUB_HOME, ".claude", "projects", slug, "session-" + process.pid, "subagents", "workflows", "wf_stub");
  mkdirSync(dir, { recursive: true });
  const journal = join(dir, "journal.jsonl");
  appendFileSync(journal, line({ type: "launched" }));
  let t = Date.parse("2026-12-08T10:00:00.000Z");
  plan.stages.forEach((s, n) => {
    const agentId = "a" + n;
    const key = "k" + n;
    appendFileSync(journal, line({ type: "started", key, agentId, label: s.label, phase: s.phase }));
    const usage = (out) => ({ input_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 50, output_tokens: out });
    const said = (id, out, at, content) => ({ type: "assistant", agentId, timestamp: new Date(at).toISOString(), effort: s.effort, message: { id, role: "assistant", model: s.model, usage: usage(out), content } });
    writeFileSync(
      join(dir, "agent-" + agentId + ".jsonl"),
      line({ type: "user", agentId, timestamp: new Date(t).toISOString(), message: { role: "user", content: "the stage prompt" } }) +
        // One streamed response written twice under one message id, then a second response.
        line(said("m1", 10, t + 1000, [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } }])) +
        line(said("m1", 30, t + 2000, [])) +
        line(said("m2", 5, t + s.ms, [{ type: "text", text: "done" }])),
    );
    writeFileSync(join(dir, "agent-" + agentId + ".meta.json"), JSON.stringify({ model: s.alias }));
    if (s.end === "result") appendFileSync(journal, line({ type: "result", key, agentId, result: s.result }));
    if (s.end === "failed") appendFileSync(journal, line({ type: "failed", key, agentId }));
    t += s.ms + 1000;
  });
}
await sleep(Number(process.env.STUB_SLEEP_MS || 0));
const cost = Number(process.env.STUB_COST || 0);
if (process.env.STUB_FAIL) {
  console.log(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, total_cost_usd: cost, num_turns: 1, session_id: "stub" }));
  process.exit(1);
}
if (budget !== null && cost > budget) {
  console.log(JSON.stringify({ type: "result", subtype: "error_max_budget_usd", is_error: true, total_cost_usd: cost, num_turns: 1, session_id: "stub", errors: ["Reached maximum budget ($" + budget + ")"] }));
  process.exit(1);
}
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: cost, num_turns: 3, session_id: "stub", result: JSON.stringify({ tasks: [], stoppedBecause: plan.stopped || "reached maxTasks=1" }) }));
`,
);
if (process.platform === "win32") writeFileSync(join(bin, "claude.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0claude-stub.mjs" %*\r\n`);
else {
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${stub}" "$@"\n`);
  chmodSync(join(bin, "claude"), 0o755);
}

const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, USERPROFILE: home, HOME: home, STUB_HOME: home };
delete env.ALON_SKILLS_GUARD;
const newRepo = (name) => {
  const repo = join(tmp, name);
  mkdirSync(join(repo, ".git"), { recursive: true });
  writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/feat/1.1\n");
  return repo;
};
const runsOf = (repo) => join(repo, ".claude", "scratch", "build-loop", "runs");
const ledgersOf = (repo) => (existsSync(runsOf(repo)) ? readdirSync(runsOf(repo)).filter((f) => f.endsWith(".jsonl")).sort() : []);
const rowsOf = (file) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
/** One driver run; returns its exit code, its output and the rows of the ledger it added. */
function drive(repo, flags, plan, stubEnv = {}) {
  const before = new Set(ledgersOf(repo));
  const r = spawnSync(process.execPath, [autobuild, "--repo", repo, ...flags], { env: { ...env, ...stubEnv, STUB_REPO: repo, STUB_PLAN: JSON.stringify(plan) }, encoding: "utf8", timeout: 120000 });
  const added = ledgersOf(repo).filter((f) => !before.has(f));
  const rows = added.length === 1 ? rowsOf(join(runsOf(repo), added[0])) : [];
  const of = (type) => rows.filter((x) => x.type === type);
  return { status: r.status, out: r.stdout || "", err: r.stderr || "", added, rows, of, end: of("run-end")[0] ?? {}, session: (n) => of("session").find((s) => s.session === n) ?? {}, stage: (label) => of("stage").find((s) => s.label === label) ?? {} };
}
const stage = (label, phase, alias, model, effort, ms, result, end = "result") => ({ label, phase, alias, model, effort, ms, result, end });
const PLAN = stage("plan", "Plan", "fable", "claude-fable-5-2", "high", 30000, { taskId: "1.1", branch: "feat/1.1" });
const BUILD = stage("build:1.1", "Build", "sonnet", "claude-sonnet-5-5", "medium", 90000, { ok: true, commits: ["abc1234 slugify"], testsPassed: true, lintPassed: true, deviations: [] });
const FULL = [
  PLAN,
  BUILD,
  stage("refute:correctness:1.1:r1", "Refute", "sonnet", "claude-sonnet-5-5", "medium", 40000, { verdict: "fail", testsRan: true, blocking: [{ file: "src/slug.js", line: 4, issue: "drops the last word" }], advisory: [] }),
  stage("refute:security:1.1:r1", "Refute", "sonnet", "claude-sonnet-5-5", "medium", 20000, { verdict: "pass", testsRan: true, blocking: [], advisory: [] }),
  stage("fix:1.1:r1", "Fix", "opus", "claude-opus-5-5", "high", 60000, { fixed: [], notFixed: [{ key: "F1", reason: "by design" }], commits: [] }),
  stage("arbiter:1.1", "Arbiter", "opus", "claude-opus-5-5", "high", 15000, null, "failed"),
  stage("close:1.1", "Close", "sonnet", "claude-sonnet-5-5", "low", 10000, { ok: true, commit: "def5678" }),
];
const repo = newRepo("repo");

// ---------- PART 1: the ledger the driver writes ----------
console.log("PART 1  scripts/autobuild.mjs writes runs/<id>.jsonl");

let r = drive(repo, ["--tasks", "1"], { stages: FULL }, { STUB_COST: "0.42" });
console.log(`\n--tasks 1, seven stages, the session reports $0.42\n         -> exit ${r.status}, ${r.added[0] ?? "no ledger"}, ${r.rows.length} rows`);
check(r.status === 0 && r.added.length === 1 && /^\d{8}T\d{9}Z-\d+\.jsonl$/.test(r.added[0] ?? ""), "the run leaves one ledger, named by its start time and pid");
const sevenStages = join(runsOf(repo), r.added[0] ?? "");
check(r.rows[0]?.type === "run" && r.rows[0].v === 1 && r.rows[0].driver === "autobuild" && r.rows[0].branch === "feat/1.1" && r.rows[0].tasks === 1 && `${r.rows[0].id}.jsonl` === r.added[0], "its first row is the run: version, driver, branch, tasks, id");
check(r.rows.at(-1)?.type === "run-end" && r.end.outcome === "done" && r.end.exit === 0 && r.end.usd === 0.42 && r.end.sessions === 1 && r.end.sessionsWithoutCost === 0, "its last row is the run's end: done, exit 0, $0.42 over 1 session");
check(r.of("stage-start").length === 7 && r.of("stage").length === 7, "every stage has a start row and a stage row (7 and 7)");
let s = r.stage("build:1.1");
check(s.stage === "build" && s.phase === "Build" && s.model === "claude-sonnet-5-5" && s.alias === "sonnet" && s.effort === "medium", `a stage row names its stage, model and effort (${s.stage}, ${s.model}, ${s.effort})`);
check(JSON.stringify(s.tokens) === JSON.stringify({ input: 200, output: 35, cacheRead: 2000, cacheWrite: 100 }), `its tokens count a streamed response once (${JSON.stringify(s.tokens)})`);
check(s.durationMs === 90000 && s.startedAt === "2026-12-08T10:00:31.000Z" && s.endedAt === "2026-12-08T10:02:01.000Z", `its duration is the transcript's own (${s.durationMs} ms)`);
check(s.usd === null && s.tools === 1 && s.toolTrail?.[0] === "Bash npm test" && s.result?.ok === true, "it carries no cost of its own (usd null), its tool calls and what the stage returned");
check(
  ["plan", "build:1.1", "refute:correctness:1.1:r1", "refute:security:1.1:r1", "fix:1.1:r1", "arbiter:1.1", "close:1.1"].map((l) => r.stage(l).outcome).join(" ") === "ok ok fail ok disputed died ok",
  `outcomes follow what each stage returned (${r.of("stage").map((x) => x.outcome).join(" ")})`,
);
s = r.session(1);
check(s.outcome === "ok" && s.usd === 0.42 && s.task === "1.1" && s.turns === 3 && s.sessionId === "stub" && s.exit === 0 && s.durationMs >= 0, "the session row has its cost, task, turns, exit code and outcome");
check(/ > Build: build:1\.1\n/.test(r.out) && / < Build: build:1\.1 -> ok=true commits=1 tests=pass/.test(r.out) && / < Arbiter: arbiter:1\.1 -> \(stopped without a result\)/.test(r.out), "the driver's progress lines are printed from those rows");

r = drive(repo, ["--tasks", "3", "--max-minutes", "0.05"], { stages: [PLAN, { ...BUILD, end: "open" }] }, { STUB_COST: "0.3", STUB_SLEEP_MS: "60000" });
console.log(`\n--tasks 3 --max-minutes 0.05, the session is stopped while build runs\n         -> exit ${r.status}, run-end ${JSON.stringify({ outcome: r.end.outcome, exit: r.end.exit, usd: r.end.usd, sessionsWithoutCost: r.end.sessionsWithoutCost })}`);
check(r.status === 4 && r.end.outcome === "cap:max-minutes" && r.end.exit === 4 && /^stopped: --max-minutes 0\.05 reached during session 1/.test(r.end.reason ?? ""), "the run-end row is the stop record: cap:max-minutes, exit 4, the driver's own line as the reason");
check(r.session(1).outcome === "cap:max-minutes" && r.session(1).usd === null && r.end.usd === 0 && r.end.sessionsWithoutCost === 1, "the stopped session has no cost (usd null) and the total says one session is missing from it");
check(r.stage("build:1.1").outcome === "cut" && r.stage("build:1.1").result === null && r.stage("plan").outcome === "ok", "the stage that was running is recorded as cut; the one before it as ok");

r = drive(repo, ["--tasks", "1"], { stages: [PLAN, { ...BUILD, result: { ok: false, commits: [], testsPassed: false, lintPassed: true, deviations: [], blockedReason: "tests fail" } }], stopped: "build blocked on 1.1: tests fail" }, { STUB_COST: "0.2" });
console.log(`\n--tasks 1, the loop ends itself: build blocked\n         -> exit ${r.status}, session ${r.session(1).outcome}, run-end ${r.end.outcome}`);
check(r.status === 0 && r.session(1).outcome === "stopped" && r.session(1).reason === "build blocked on 1.1: tests fail" && r.end.outcome === "done" && r.stage("build:1.1").outcome === "fail", "a loop that ends itself is a stopped session with its reason, in a run that ended normally");

r = drive(repo, ["--tasks", "2"], { stages: [PLAN] }, { STUB_COST: "0.1", STUB_FAIL: "1" });
console.log(`\n--tasks 2, claude exits 1\n         -> exit ${r.status}, session ${r.session(1).outcome}, run-end ${r.end.outcome}`);
check(r.status === 1 && r.session(1).outcome === "failed" && r.session(1).exit === 1 && r.session(1).usd === 0.1 && r.end.outcome === "failed" && r.end.exit === 1 && r.end.reason === "claude exited 1; stopping", "a failed session and its run are recorded as failed, with the cost it did report");

const capRepo = newRepo("caprepo");
r = drive(capRepo, ["--tasks", "5", "--max-cost", "1"], {}, { STUB_COST: "0.6" });
console.log(`\n--tasks 5 --max-cost 1, each session reports $0.60, no Workflow run on disk\n         -> exit ${r.status}, run-end ${JSON.stringify({ outcome: r.end.outcome, usd: r.end.usd, sessions: r.end.sessions })}`);
check(r.status === 4 && r.end.outcome === "cap:max-cost" && r.end.usd === 1.2 && r.end.sessions === 2 && r.session(1).outcome === "ok" && r.session(2).outcome === "cap:max-cost", "the cost cap is recorded: session 1 ok, session 2 and the run cap:max-cost, $1.20 over 2 sessions");
check(r.rows[0].maxCost === 1 && r.of("stage").length === 0 && r.rows.length === 4, "with no journal to read the ledger still has the run, both sessions and the end (4 rows)");

r = drive(capRepo, ["--tasks", "5", "--max-cost", "1"], {}, { STUB_COST: "0.5" });
check(r.status === 4 && r.end.outcome === "cap:max-cost" && /session 3 not started$/.test(r.end.reason ?? "") && r.of("session").length === 2 && r.of("session").every((x) => x.outcome === "ok"), "a cap met between sessions ends the run, not a session (both ok, run cap:max-cost)");

// ---------- PART 2: ledger report ----------
console.log("\nPART 2  ledger.mjs report: failure attribution across runs");
const cli = (script, args, cwd = repo, extra = {}) => {
  const x = spawnSync(process.execPath, [script, ...args], { cwd, env: { ...env, ...extra }, encoding: "utf8", timeout: 60000 });
  return { status: x.status, out: x.stdout || "", err: x.stderr || "" };
};
let c = cli(ledgerCli, ["report"]);
console.log(c.out.split("\n").map((l) => `         ${l}`).join("\n"));
check(c.status === 0 && /^ledger report: 4 run\(s\), 4 session\(s\), 12 stage\(s\)/.test(c.out), "the report covers the repo's four runs");
check(/reported cost: \$0\.72 over 3 session\(s\); 1 session\(s\) reported none/.test(c.out), "the cost is what was reported, and the report says a session is missing from it");
check(/Where sessions stopped: 3 of 4/.test(c.out) && /cap:max-minutes at build\s+1/.test(c.out) && /stopped at build\s+1/.test(c.out) && /failed at no stage\s+1/.test(c.out), "each stopped session is attributed to the stage it stopped at");
check(/session 1 task 1\.1: cap:max-minutes at build:1\.1 \(cut\)/.test(c.out) && /session 1 task 1\.1: stopped at build:1\.1 \(fail\) - build blocked on 1\.1: tests fail/.test(c.out), "and listed with its run, task, stage and reason");
check(/\n  build\s+3\s+1\s+1\s+\.\s+\.\s+\.\s+1\s+1:30\s+105\s+6900\n/.test(c.out), "the stage table counts build 3 times: 1 ok, 1 fail, 1 cut, median 1:30");
check(/\n  correctness\s+1\s+1\s+1\n/.test(c.out) && /\n  security\s+1\s+0\s+0\n/.test(c.out), "the refute lenses are counted with their failures and blocking findings");
c = cli(ledgerCli, ["report", "--json", "--last", "2"]);
let j = {};
try {
  j = JSON.parse(c.out);
} catch {}
check(c.status === 0 && j.runs?.length === 2 && j.sessions === 2 && j.usd === 0.3 && j.stopped?.length === 2 && j.stoppedBy?.some((w) => w.what === "stopped at build" && w.n === 1), "--json --last 2 gives the same figures for the newest two runs as one document");
c = cli(ledgerCli, ["report"], tmp);
check(c.status === 2 && /no ledgers in /.test(c.err), "a repo with no ledgers is said so (exit code 2)");

// ---------- PART 3: OpenTelemetry export ----------
console.log("\nPART 3  ledger.mjs export: OTLP/JSON spans");
const otlpFile = join(tmp, "spans.json");
c = cli(ledgerCli, ["export", "--out", otlpFile]);
let spans = [];
try {
  spans = JSON.parse(readFileSync(otlpFile, "utf8")).resourceSpans[0].scopeSpans[0].spans;
} catch {}
console.log(`         ${c.err.trim()}`);
check(c.status === 0 && spans.length === 20, `one span per run, session and finished stage (4 + 4 + 12 = ${spans.length})`);
check(spans.every((x) => /^[0-9a-f]{32}$/.test(x.traceId) && /^[0-9a-f]{16}$/.test(x.spanId)) && new Set(spans.map((x) => x.spanId)).size === spans.length && new Set(spans.map((x) => x.traceId)).size === 4, "ids are hex strings of 16 and 8 bytes, unique, one trace per run");
const byId = new Map(spans.map((x) => [x.spanId, x]));
check(spans.filter((x) => !x.parentSpanId).length === 4 && spans.every((x) => !x.parentSpanId || byId.get(x.parentSpanId)?.traceId === x.traceId), "each trace has one root (the run) and every other span's parent is in its trace");
check(spans.every((x) => x.kind === 1 && /^\d{19}$/.test(x.startTimeUnixNano) && /^\d{19}$/.test(x.endTimeUnixNano) && BigInt(x.endTimeUnixNano) >= BigInt(x.startTimeUnixNano)), "kind is an integer, times are nanoseconds as decimal strings, no span ends before it starts");
const attr = (x, key) => x?.attributes.find((a) => a.key === key)?.value;
const cut = spans.find((x) => attr(x, "buildloop.outcome")?.stringValue === "cut");
check(cut?.status?.code === 2 && cut.name === "build:1.1" && attr(cut, "gen_ai.request.model")?.stringValue === "claude-sonnet-5-5" && attr(cut, "gen_ai.usage.output_tokens")?.intValue === "35", "the cut stage is an error span with its model and tokens as attributes");
const okStage = spans.find((x) => x.name === "close:1.1");
check(okStage && !("status" in okStage) && byId.get(okStage.parentSpanId)?.name === "session 1", "a stage that passed has no status set and hangs under its session");
c = cli(ledgerCli, ["export"]);
check(c.status === 0 && c.out.trim() === readFileSync(otlpFile, "utf8"), "a second export gives the same document, ids included (stdout when no --out)");

const received = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    received.push({ method: req.method, url: req.url, type: req.headers["content-type"], auth: req.headers["x-test-auth"], body });
    res.writeHead(req.url === "/v1/traces" ? 200 : 404, { "Content-Type": "application/json" }).end("{}");
  });
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const post = (endpoint) =>
  new Promise((done) => {
    const child = spawn(process.execPath, [ledgerCli, "export", "--endpoint", endpoint, "--header", "X-Test-Auth: abc"], { cwd: repo, env });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (status) => done({ status, err }));
  });
c = await post(`http://127.0.0.1:${server.address().port}`);
console.log(`         ${c.err.trim()}`);
check(c.status === 0 && received.length === 1 && received[0].method === "POST" && received[0].url === "/v1/traces" && received[0].type === "application/json" && received[0].auth === "abc", "--endpoint POSTs to <url>/v1/traces as application/json, with the --header");
check(received[0]?.body === readFileSync(otlpFile, "utf8"), "the receiver got the same document");
c = await post(`http://127.0.0.1:${server.address().port}/other`);
check(c.status === 1 && /HTTP 404/.test(c.err), "a receiver that refuses the spans fails the export (exit code 1)");
server.close();

// ---------- PART 4: the tracker reads the ledger instead of the journal ----------
console.log("\nPART 4  scripts/tracker.mjs draws a driver run from its ledger");
const labels = FULL.map((x) => x.label);
const emptyHome = join(tmp, "empty-home");
mkdirSync(emptyHome);
const html1 = join(tmp, "t1.html");
c = cli(tracker, ["--ledger", sevenStages, "--out", html1], tmp, { USERPROFILE: emptyHome, HOME: emptyHome });
let page = existsSync(html1) ? readFileSync(html1, "utf8") : "";
console.log(`         ${c.out.trim() || c.err.trim()}`);
check(c.status === 0 && /: 7 items \(ledger\), 0 running/.test(c.out), "with no ~/.claude to read, --ledger draws the run's seven stages");
check(labels.every((l) => page.includes(l)) && page.includes("LEDGER · WORKFLOW TRACKER") && page.includes("claude-opus-5-5") && page.includes("drops the last word"), "the page has every stage label, its model and what the stage returned");
check(!existsSync(join(emptyHome, ".claude")), "and it left that home untouched");

// A journal for the same repo, newer than the ledger and holding a stage the ledger never saw.
const wfRoot = join(home, ".claude", "projects", repo.replace(/[^A-Za-z0-9]/g, "-"));
const wfDir = join(wfRoot, readdirSync(wfRoot)[0], "subagents", "workflows", "wf_stub");
appendFileSync(join(wfDir, "journal.jsonl"), JSON.stringify({ type: "started", key: "kx", agentId: "ax", label: "journal-only:9.9", phase: "Build" }) + "\n");
const html2 = join(tmp, "t2.html");
c = cli(tracker, ["--out", html2]);
page = existsSync(html2) ? readFileSync(html2, "utf8") : "";
console.log(`         ${c.out.trim() || c.err.trim()}`);
const last = ledgersOf(repo).at(-1).replace(/\.jsonl$/, "");
check(c.status === 0 && c.out.startsWith(`${last}: `) && /\(ledger\)/.test(c.out), "run in the repo with no flags, the tracker picks the repo's newest ledger over the journal");
check(page.includes("plan") && !page.includes("journal-only"), "and what it draws comes from the ledger: the journal-only stage is not on the page");
const html3 = join(tmp, "t3.html");
c = cli(tracker, ["--run", wfDir, "--out", html3]);
page = existsSync(html3) ? readFileSync(html3, "utf8") : "";
check(c.status === 0 && /\(claude\)/.test(c.out) && page.includes("journal-only:9.9"), "--run <dir> still reads a journal, for a Workflow run that has no ledger");
c = cli(tracker, ["--ledger", "--out", join(tmp, "t4.html")], tmp);
check(c.status === 2 && /no ledger found/.test(c.err), "--ledger where there is none says so (exit code 2)");

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);

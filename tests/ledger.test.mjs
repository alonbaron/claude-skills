#!/usr/bin/env node
// The harness Phase 3 exit check: the tracker reads the run ledger instead of the internal journal.
// No Claude calls, no network beyond 127.0.0.1.   node tests/ledger.test.mjs
//
// Part 1 runs scripts/autobuild.mjs against a stand-in `claude` that leaves a Workflow run on disk the way Claude Code
//        does (journal.jsonl, agent-<id>.jsonl, agent-<id>.meta.json) and checks the ledger the driver wrote.
// Part 2 runs "ledger.mjs report" over those runs: which stage each stopped session stopped at.
// Part 3 runs "ledger.mjs export": the spans are valid OTLP/JSON and reach an OTLP/HTTP receiver.
// Part 4 runs scripts/tracker.mjs: it draws a run from the ledger with no ~/.claude to read, and with no flag picks
//        a run that is going, or the newer of the repo's last ledger and the newest session.
// Part 5 calls the writer and the readers directly: rows over several ticks, an interrupted run, a ledger somebody
//        else wrote (odd outcomes, control characters, a date that does not parse), a run whose driver was killed.

import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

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
  `import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  const dir = join(process.env.STUB_HOME, ".claude", "projects", slug, "session-" + randomUUID(), "subagents", "workflows", "wf_stub");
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
if (process.env.STUB_REPLY === "nojson") {
  console.log("no document here");
  process.exit(0);
}
const reply = { limit: "You've hit your usage limit", nostop: "all done" }[process.env.STUB_REPLY] ?? JSON.stringify({ tasks: [], stoppedBecause: plan.stopped || "reached maxTasks=1" });
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: cost, num_turns: 3, session_id: "stub", result: reply }));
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
const ledgersOf = (repo) => {
  try {
    return readdirSync(runsOf(repo)).filter((f) => f.endsWith(".jsonl")).sort();
  } catch {
    return [];
  }
};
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
check(s.usd === null && s.measured === true && s.tools === 1 && s.toolTrail?.[0] === "Bash npm test" && s.result?.ok === true, "it carries no cost of its own (usd null), its tool calls and what the stage returned, and says its figures were measured");
check(
  ["plan", "build:1.1", "refute:correctness:1.1:r1", "refute:security:1.1:r1", "fix:1.1:r1", "arbiter:1.1", "close:1.1"].map((l) => r.stage(l).outcome).join(" ") === "ok ok fail ok disputed died ok",
  `outcomes follow what each stage returned (${r.of("stage").map((x) => x.outcome).join(" ")})`,
);
s = r.session(1);
check(s.outcome === "ok" && s.usd === 0.42 && s.task === "1.1" && s.turns === 3 && s.sessionId === "stub" && s.exit === 0 && s.durationMs >= 0, "the session row has its cost, task, turns, exit code and outcome");
check(/ > Build: build:1\.1\n/.test(r.out) && / < Build: build:1\.1 -> ok=true commits=1 tests=pass/.test(r.out) && / < Arbiter: arbiter:1\.1 -> \(stopped without a result\)/.test(r.out), "the driver's progress lines are printed from those rows");

r = drive(repo, ["--tasks", "3", "--max-minutes", "0.1"], { stages: [PLAN, { ...BUILD, end: "open" }] }, { STUB_COST: "0.3", STUB_SLEEP_MS: "60000" });
console.log(`\n--tasks 3 --max-minutes 0.1, the session is stopped while build runs\n         -> exit ${r.status}, run-end ${JSON.stringify({ outcome: r.end.outcome, exit: r.end.exit, usd: r.end.usd, sessionsWithoutCost: r.end.sessionsWithoutCost })}`);
check(r.status === 4 && r.end.outcome === "cap:max-minutes" && r.end.exit === 4 && /^stopped: --max-minutes 0\.1 reached during session 1/.test(r.end.reason ?? ""), "the run-end row is the stop record: cap:max-minutes, exit 4, the driver's own line as the reason");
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

// The other ways a session ends the run, in a repo of their own so the report below keeps its four runs.
const edgeRepo = newRepo("edgerepo");
console.log("\nreplies the driver cannot use");
r = drive(edgeRepo, ["--tasks", "2"], { stages: [PLAN] }, { STUB_COST: "0.1", STUB_REPLY: "limit" });
check(r.status === 1 && r.session(1).outcome === "limit" && r.session(1).usd === 0.1 && r.end.outcome === "failed" && /^usage or rate limit hit: You've hit your usage limit/.test(r.end.reason ?? ""), "a usage limit is a session that ended on the limit, in a run that failed, with the cost it reported");
r = drive(edgeRepo, ["--tasks", "2"], { stages: [PLAN] }, { STUB_COST: "0.1", STUB_REPLY: "nostop" });
check(r.status === 1 && r.session(1).outcome === "failed" && r.session(1).usd === 0.1 && r.end.reason === "no stoppedBecause in the reply; stopping", "a reply with no stoppedBecause is a failed session with that reason");
r = drive(edgeRepo, ["--tasks", "2"], { stages: [PLAN] }, { STUB_COST: "0.1", STUB_REPLY: "nojson" });
check(r.status === 1 && r.session(1).outcome === "failed" && r.session(1).usd === null && r.end.sessionsWithoutCost === 1 && r.end.reason === "no JSON result from claude; stopping", "output that is no result document is a failed session with no cost (usd null)");

// A runs directory that cannot be made: the build goes on, and says once that it has no ledger.
const blockedRepo = newRepo("blockedrepo");
mkdirSync(dirname(runsOf(blockedRepo)), { recursive: true });
writeFileSync(runsOf(blockedRepo), "a file where the runs directory should be");
r = drive(blockedRepo, ["--tasks", "2"], { stages: [PLAN] }, { STUB_COST: "0.1" });
console.log(`\n--tasks 2 where runs/ cannot be made\n         -> exit ${r.status}, ${(r.out.match(/ledger: write failed/g) ?? []).length} "ledger: write failed" line(s)`);
check(r.status === 0 && (r.out.match(/ledger: write failed/g) ?? []).length === 1 && (r.out.match(/session \d\/2 starting/g) ?? []).length === 2 && /the ledger \(not written\)/.test(r.out), "a ledger that cannot be started does not stop the run: both sessions ran, exit 0, one line says so");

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
check(/Sessions that did not end "ok": 3 of 4/.test(c.out) &&/cap:max-minutes at build\s+1/.test(c.out) && /stopped at build\s+1/.test(c.out) && /failed at no stage\s+1/.test(c.out), "each stopped session is attributed to the stage it stopped at");
check(/session 1 task 1\.1: cap:max-minutes at build:1\.1 \(cut\)/.test(c.out) && /session 1 task 1\.1: stopped at build:1\.1 \(fail\) - build blocked on 1\.1: tests fail/.test(c.out), "and listed with its run, task, stage and reason");
check(/\n  build\s+3\s+1\s+1\s+\.\s+\.\s+\.\s+1\s+1:30\s+105\s+6900(\s+~\$\d+\.\d\d)?\n/.test(c.out), "the stage table counts build 3 times: 1 ok, 1 fail, 1 cut, median 1:30");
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
    if (req.url.startsWith("/moved")) return res.writeHead(307, { Location: "/v1/traces" }).end();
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
c = await post(`http://127.0.0.1:${server.address().port}/moved`);
check(c.status === 1 && /could not reach/.test(c.err) && received.filter((x) => x.url === "/v1/traces").length === 1, "a receiver that redirects is not followed: the spans and the --header go to the named host only (exit code 1)");
server.close();
c = cli(ledgerCli, ["export", "--out", "--endpoint", "http://127.0.0.1:9"]);
check(c.status === 2 && /--out needs a value/.test(c.err) && !existsSync(join(repo, "--endpoint")), "a flag with no value is refused (exit code 2), not read as the next flag's name");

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

// With no flag. A journal that moved after the repo's last run ended, holding a stage no ledger saw: the newer one.
const wfRoot = join(home, ".claude", "projects", repo.replace(/[^A-Za-z0-9]/g, "-"));
const wfDir = join(wfRoot, readdirSync(wfRoot)[0], "subagents", "workflows", "wf_stub");
const touchJournal = (label) => appendFileSync(join(wfDir, "journal.jsonl"), JSON.stringify({ type: "started", key: label, agentId: "ax", label, phase: "Build" }) + "\n");
await sleep(50);
touchJournal("journal-only:9.9");
const html2 = join(tmp, "t2.html");
c = cli(tracker, ["--out", html2]);
page = existsSync(html2) ? readFileSync(html2, "utf8") : "";
console.log(`         ${c.out.trim() || c.err.trim()}`);
check(c.status === 0 && !/\(ledger\)/.test(c.out) && page.includes("journal-only:9.9"), "run in the repo with no flags, a session that moved after the repo's last run ended is the newer one, and is drawn");
const html3 = join(tmp, "t3.html");
c = cli(tracker, ["--run", wfDir, "--out", html3]);
page = existsSync(html3) ? readFileSync(html3, "utf8") : "";
check(c.status === 0 && /\(claude\)/.test(c.out) && page.includes("journal-only:9.9"), "--run <dir> still reads a journal, for a Workflow run that has no ledger");
// The driver runs again: now its ledger is the newest thing there is.
r = drive(repo, ["--tasks", "1"], { stages: [PLAN] }, { STUB_COST: "0.1" });
c = cli(tracker, ["--out", html2]);
page = existsSync(html2) ? readFileSync(html2, "utf8") : "";
console.log(`         ${c.out.trim() || c.err.trim()}`);
check(c.status === 0 && r.added.length === 1 && c.out.startsWith(`${r.added[0]?.replace(/\.jsonl$/, "")}: 1 items (ledger)`) && page.includes("LEDGER · WORKFLOW TRACKER") && !page.includes("journal-only"), "after the driver runs again, no flags draws that run from its ledger");

// Ledgers written by hand: a run whose driver still exists (this test), and one whose driver is gone.
const hand = (dir, name, rows) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), rows.map((x) => JSON.stringify(x)).join("\n") + "\n");
  return join(dir, name);
};
const at = (sec) => new Date(Date.parse("2026-12-08T12:00:00.000Z") + sec * 1000).toISOString();
const openRun = (pid) => [
  { v: 1, type: "run", at: at(0), id: "hand", repo: "x", pid, driver: "autobuild" },
  { type: "stage-start", at: at(1), session: 1, key: "k0", stage: "build", label: "build:2.1", phase: "Build", agentId: "a0" },
];
const liveRepo = newRepo("liverepo");
hand(runsOf(liveRepo), "20261208T120000000Z-1.jsonl", openRun(process.pid));
await sleep(50);
touchJournal("after-the-live-ledger:9.9");
c = cli(tracker, ["--out", join(tmp, "t5.html")], liveRepo);
console.log(`         ${c.out.trim() || c.err.trim()}`);
check(c.status === 0 && /: 1 items \(ledger\), 1 running/.test(c.out), "a run that is going in the repo is drawn even when a session elsewhere moved later, its open stage as running");
const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
const deadLedger = hand(join(tmp, "dead"), "20261208T120000000Z-2.jsonl", openRun(deadPid));
const html6 = join(tmp, "t6.html");
c = cli(tracker, ["--ledger", deadLedger, "--watch", "--out", html6], tmp);
page = existsSync(html6) ? readFileSync(html6, "utf8") : "";
console.log(`         ${c.out.trim() || c.err.trim()}`);
check(c.status === 0 && /: 1 items \(ledger\), 0 running/.test(c.out) && page.includes("never closed: the driver ended"), "a ledger whose driver is gone is over: --watch returns, and the stage it left open is drawn as stopped, not running");
c = cli(ledgerCli, ["report", deadLedger]);
check(c.status === 0 && /\sunfinished\n/.test(c.out) &&/1 run\(s\), 0 session\(s\), 0 stage\(s\)/.test(c.out), "and the report calls that run unfinished");

// A stage row's own outcome is what is drawn, whatever its result looks like.
const oddLedger = hand(join(tmp, "odd"), "20261208T120000000Z-3.jsonl", [
  { v: 1, type: "run", at: at(0), id: "odd", repo: "x", pid: deadPid, driver: "someone-else" },
  { type: "stage", at: at(9), session: 1, key: "s1", stage: "refute", label: "refute:correctness:1.1:r1", phase: "Refute", startedAt: at(1), endedAt: at(9), durationMs: 8000, measured: true, outcome: "fail", result: { verdict: "pass", blocking: [] } },
  { type: "stage", at: at(20), session: 1, key: "s2", stage: "fix\u0007", label: "fix:1.1:r1", phase: "Fix", startedAt: at(10), endedAt: at(20), durationMs: 10000, measured: true, outcome: "ok", result: { fixed: ["F1"] } },
  { type: "stage", at: at(21), session: 1, key: "s3", stage: "close", label: "close:1.1", phase: "Close", startedAt: "not a date", endedAt: at(21), durationMs: null, measured: false, outcome: "ok", result: null },
  { type: "session", at: at(22), session: 1, sessionId: "x", task: "1.1\u001b[2J", startedAt: at(0), endedAt: at(22), durationMs: 22000, usd: 0.5, turns: 2, exit: 0, outcome: "stopped", reason: "no eligible task" },
  { type: "run-end", at: at(23), outcome: "done", exit: 0, reason: "no eligible task", sessions: 1, usd: 0.5, sessionsWithoutCost: 0, durationMs: 23000 },
]);
const html7 = join(tmp, "t7.html");
c = cli(tracker, ["--ledger", oddLedger, "--out", html7], tmp);
page = existsSync(html7) ? readFileSync(html7, "utf8") : "";
check(c.status === 0 && / failed<\/span><span class="kd [^"]*">STAGE<\/span><span class="lb">refute:correctness:1\.1:r1</.test(page) && / done<\/span><span class="kd [^"]*">STAGE<\/span><span class="lb">close:1\.1</.test(page), "the tracker draws the outcome a stage row carries: a row marked fail is failed, one marked ok with no result is done");

// A .jsonl that is not a ledger, lying in the directory the tracker is run from.
const strayDir = join(tmp, "stray");
hand(strayDir, "notes.jsonl", openRun(process.pid));
c = cli(tracker, ["--out", join(tmp, "t8.html")], strayDir, { USERPROFILE: emptyHome, HOME: emptyHome });
check(c.status === 2 && /no session or workflow run found/.test(c.err), "with no flags, a stray .jsonl in the current directory is not taken for a ledger");
c = cli(tracker, ["--ledger", "--out", join(tmp, "t4.html")], strayDir);
check(c.status === 2 && /no ledger found/.test(c.err), "--ledger where there is none says so (exit code 2)");

// ---------- PART 5: the writer and the readers, called directly ----------
console.log("\nPART 5  scripts/ledger.mjs: rows over several ticks, an interrupted run, a ledger somebody else wrote");
const { openLedger, outcomeOf, readLedger, summarize, toOtlp } = await import(pathToFileURL(ledgerCli).href);
const verifyOutcome = (result) => outcomeOf({ died: false, result: { verdict: "pass", ran: ["opened /"], failures: [], ...result } });
check(verifyOutcome({}) === "ok" && verifyOutcome({ ran: [] }) === "fail" && verifyOutcome({ failures: ["blank page"] }) === "fail" && verifyOutcome({ verdict: "fail" }) === "fail", "a verify stage is ok only when a check ran and none failed, as the loop judges it");
const uRepo = newRepo("unitrepo");
const uHome = join(tmp, "unit-home");
const uWf = (name) => join(uHome, ".claude", "projects", uRepo.replace(/[^A-Za-z0-9]/g, "-"), "s1", "subagents", "workflows", name);
const jline = (o) => JSON.stringify(o) + "\n";
mkdirSync(uWf("wf1"), { recursive: true });
const uJournal = join(uWf("wf1"), "journal.jsonl");
let L = openLedger(uRepo, { driver: "test", v: 99, type: "not-a-run" }, uHome);
let S = L.session(1, Date.now() - 2000);
const ticks = [S.tick().length];
const planResult = jline({ type: "result", key: "k0", agentId: "a0", result: { taskId: "7.7\u001b[31m" } });
appendFileSync(uJournal, jline({ type: "started", key: "k0", agentId: "a0", label: "plan", phase: "Plan" }) + planResult.slice(0, 24));
ticks.push(S.tick().length, S.tick().length);
appendFileSync(uJournal, planResult.slice(24) + jline({ type: "started", key: "k1", agentId: "a1", label: "build:7.7", phase: "Build" }));
ticks.push(S.tick().length, S.tick().length);
check(ticks.join(" ") === "0 1 0 2 0", `ticks add only what is new, and a half-written journal line waits for its end (rows per tick: ${ticks.join(" ")})`);
const ended = L.end({ outcome: "interrupted", exit: 130, reason: "the driver exited before the run ended" });
const again = L.end({ outcome: "done", exit: 0, reason: "" });
let rows = rowsOf(L.path);
check(rows.map((x) => x.type).join(" ") === "run stage-start stage stage-start stage session run-end" && rows[0].v === 1 && rows[0].type === "run", `ending a run with a session open closes it first (${rows.map((x) => x.type).join(" ")}), and the caller's fields cannot replace the row's own`);
check(rows[4].outcome === "cut" && rows[5].outcome === "interrupted" && rows[6].outcome === "interrupted" && rows[6].exit === 130 && ended?.type === "run-end" && again === null, "the open stage is cut, the session and the run are interrupted, and a second end() writes nothing");
check(rows[2].measured === false && rows[2].tokens === null && rows[2].tools === null && rows[2].durationMs === null && rows[2].outcome === "ok", "a stage with no transcript to read has unknown figures (null, measured false), not zeros");
check(rows[5].task === "7.7 [31m", `the task id is written on one line with its control characters out (${JSON.stringify(rows[5].task)})`);
let sum = summarize([readLedger(L.path)]);
check(sum.stages.find((x) => x.stage === "plan")?.medianMs === null, "and the report's median leaves that stage out instead of counting 0:00");

// A second session of one run never reads the Workflow run the first one read.
await sleep(5);
L = openLedger(uRepo, { driver: "test" }, uHome);
S = L.session(1, 0);
const first = S.tick().length;
S.close({ outcome: "ok", reason: "" });
S = L.session(2, 0);
const before = S.tick().length;
mkdirSync(uWf("wf2"), { recursive: true });
appendFileSync(join(uWf("wf2"), "journal.jsonl"), jline({ type: "started", key: "k0", agentId: "b0", label: "plan", phase: "Plan" }));
const after = S.tick();
L.end({ outcome: "done", exit: 0, reason: "" });
check(first === 3 && before === 0 && after.length === 1 && after[0].agentId === "b0", `session 2 passes over the journal session 1 read and binds its own (${first} rows, then ${before}, then ${after.length})`);

// The ledger somebody else wrote (above): attribution, control characters, a date that does not parse.
sum = summarize([readLedger(oddLedger)]);
check(sum.stopped.length === 1 && sum.stopped[0].outcome === "stopped" && sum.stopped[0].stage === null, "a session that ended itself after a fix came back ok is not blamed on the refute that failed before it");
c = cli(ledgerCli, ["report", oddLedger]);
check(c.status === 0 && !/[\u0000-\u0009\u000b-\u001f\u007f]/.test(c.out) && /task 1\.1 \[2J: stopped - no eligible task/.test(c.out), "the report prints no control character from a ledger it was handed");
const badLedger = hand(join(tmp, "bad"), "20261208T120000000Z-4.jsonl", [{ v: 1, type: "run", at: "yesterday", id: "bad", repo: "x", pid: deadPid }]);
c = cli(ledgerCli, ["export", oddLedger, badLedger]);
let doc = {};
try {
  doc = JSON.parse(c.out);
} catch {}
spans = doc.resourceSpans?.[0]?.scopeSpans?.[0]?.spans ?? [];
console.log(`         ${c.err.trim().split("\n")[0]}`);
check(c.status === 0 && spans.length === 4 && /^left out 2 span\(s\)/.test(c.err), `rows with no readable time are left out and counted, and the rest is still exported (${spans.length} spans)`);
const stoppedSpan = spans.find((x) => x.name === "session 1");
check(stoppedSpan && !("status" in stoppedSpan) && spans.find((x) => x.name === "refute:correctness:1.1:r1")?.status?.code === 2, "a session that ended itself is not an error span; the stage that failed is");
check(readLedger(deadLedger).live === false && readLedger(join(runsOf(liveRepo), "20261208T120000000Z-1.jsonl")).live === true && readLedger(oddLedger).live === false, "a ledger is live only while it has no run-end row and its driver still exists");

// ---------- PART 6: a driver that runs each stage as its own process ----------
console.log("\nPART 6  scripts/ledger.mjs: a driver that knows its stages writes them itself, each with its cost");
const hDir = join(tmp, "harness-runs");
// uHome still holds Workflow journals for uRepo: an ordinary session would bind one, this one must not look.
L = openLedger(uRepo, { driver: "harness" }, uHome, hDir);
S = L.session(1, 0, true);
const ownTick = S.tick().length;
S.stageStart({ key: "s1", label: "plan", phase: "Plan" });
const planRow = S.stageEnd("s1", { result: { taskId: "1.2" }, model: "claude-fable-5-2", effort: "high", usd: 0.31, turns: 4, tokens: { input: 10, output: 200, cacheRead: 3000, cacheWrite: 400 } });
S.stageStart({ key: "s2", label: "build:1.2", phase: "Build" });
const buildRow = S.stageEnd("s2", { result: { ok: false, blockedReason: "tests fail" }, alias: "sonnet", model: "claude-sonnet-5-5", effort: "medium", usd: 0.5, turns: 9 });
S.stageStart({ key: "s3", label: "refute:correctness:1.2:r1", phase: "Refute" });
const diedRow = S.stageEnd("s3", { died: true });
const twice = S.stageEnd("s3", { result: { verdict: "pass" }, usd: 9 });
S.stageStart({ key: "s4", label: "close:1.2", phase: "Close" });
S.close({ outcome: "stopped", reason: "build blocked on 1.2: tests fail" });
const late = S.stageStart({ key: "s5", label: "plan", phase: "Plan" });
L.end({ outcome: "done", exit: 0, reason: "build blocked on 1.2: tests fail" });
rows = rowsOf(L.path);
check(L.path.startsWith(hDir) && ownTick === 0 && !L.path.startsWith(runsOf(uRepo)) && rows.map((x) => x.type).join(" ") === "run stage-start stage stage-start stage stage-start stage stage-start stage session run-end", `the ledger is written where the driver says, no journal is read, and the rows are the driver's own (${rows.map((x) => x.type).join(" ")})`);
check(planRow.usd === 0.31 && planRow.alias === "fable" && planRow.turns === 4 && planRow.measured === true && planRow.tools === null && planRow.agentId === null && planRow.outcome === "ok" && planRow.tokens.output === 200 && planRow.durationMs >= 0, "a stage row carries the cost, model, effort, tokens and turns its process reported");
check(buildRow.outcome === "fail" && buildRow.alias === "sonnet" && diedRow.outcome === "died" && diedRow.usd === null && diedRow.result === null && twice === null, "a stage that reported not ok is a fail, one that died has no cost and no result, and a stage ends once");
check(rows[8].outcome === "cut" && rows[8].key === "s4" && rows[8].usd === null && late === null, "closing the session cuts the stage still open, and a closed session takes no more stages");
check(rows[9].usd === 0.81 && rows[9].task === "1.2" && rows[10].usd === 0.81 && rows[10].sessionsWithoutCost === 0, `the session's cost is the sum its stages reported, and so is the run's ($${rows[9].usd})`);
check(rows[9].stagesWithoutCost === 2 && rows[10].stagesWithoutCost === 2, `and both rows say that sum is short of two stages, the one that died and the one that was cut (session ${rows[9].stagesWithoutCost}, run ${rows[10].stagesWithoutCost})`);
const plain = openLedger(uRepo, { driver: "test" }, emptyHome, join(tmp, "plain-runs"));
check(plain.session(1, 0).stageStart({ key: "x", label: "plan", phase: "Plan" }) === null, "an ordinary session, which reads the journal, takes no stage from its caller");
plain.end({ outcome: "done", exit: 0, reason: "" });
c = cli(ledgerCli, ["report", "--dir", hDir]);
console.log(c.out.split("\n").map((l) => `         ${l}`).join("\n"));
check(c.status === 0 && /\n  stage .* in tok\s+cost\n/.test(c.out) && /\n  plan\s+1\s+1\s.*\s\$0\.31\n/.test(c.out) && /\n  build\s+1\s.*\s\$0\.50\n/.test(c.out) && /\n  refute\s+1\s.*\s-\n/.test(c.out), "the report gains a cost column once stages carry a cost: plan $0.31, build $0.50, none for the stage that died");
check(/stopped at close:1\.2 \(cut\)/.test(c.out) && /reported cost: \$0\.81 over 1 session/.test(c.out), "and attributes the stopped session and totals the cost as before");
check(/reported cost: \$0\.81 over 1 session\(s\); 2 stage\(s\) of the sessions counted reported none, so the total misses them\n/.test(c.out) && /\n  \S+\s+1\s+4\s+\S+\s+\$0\.81\+\?\s+done\n/.test(c.out), "the report says the total is short of two stages, and marks the run's cost with +?");
// A session whose stages all reported a cost, and a Workflow session, whose cost is its own: neither is short of anything.
const whole = openLedger(uRepo, { driver: "harness" }, uHome, join(tmp, "whole-runs"));
S = whole.session(1, 0, true);
S.stageStart({ key: "s1", label: "plan", phase: "Plan" });
S.stageEnd("s1", { result: { taskId: null }, usd: 0.2 });
const wholeSession = S.close({ outcome: "stopped", reason: "no eligible task" }).at(-1);
const wholeEnd = whole.end({ outcome: "done", exit: 0, reason: "" });
const own = openLedger(uRepo, { driver: "test" }, emptyHome, join(tmp, "own-cost-runs"));
const ownSession = own.session(1, 0).close({ outcome: "ok", reason: "", usd: 0.4 }).at(-1);
const ownEnd = own.end({ outcome: "done", exit: 0, reason: "" });
check(wholeSession.stagesWithoutCost === 0 && wholeEnd.stagesWithoutCost === 0 && ownSession.stagesWithoutCost === 0 && ownEnd.stagesWithoutCost === 0, "a session whose stages all reported, and one that reported its own cost, are short of none");
c = cli(ledgerCli, ["report", "--dir", join(tmp, "whole-runs")]);
check(c.status === 0 && /reported cost: \$0\.20 over 1 session\(s\)\n/.test(c.out) && !c.out.includes("+?"), "and their report carries no such note and no +?");
c = cli(ledgerCli, ["export", "--dir", hDir]);
try {
  doc = JSON.parse(c.out);
} catch {
  doc = {};
}
spans = doc.resourceSpans?.[0]?.scopeSpans?.[0]?.spans ?? [];
const costOf = (name) => spans.find((x) => x.name === name)?.attributes?.find((a) => a.key === "buildloop.cost_usd")?.value?.doubleValue;
check(c.status === 0 && costOf("plan") === 0.31 && costOf("build:1.2") === 0.5 && costOf("refute:correctness:1.2:r1") === undefined, "the export puts each stage's cost on its span, and none on the span of a stage that reported none");
const htmlOwn = join(tmp, "t6.html");
c = cli(tracker, ["--ledger", L.path, "--out", htmlOwn], tmp, { USERPROFILE: emptyHome, HOME: emptyHome });
console.log(`         ${c.out.trim() || c.err.trim()}`);
check(c.status === 0 && existsSync(htmlOwn) && readFileSync(htmlOwn, "utf8").includes("build:1.2"), "the tracker draws that ledger too");


// A Workflow session reports one cost: each of its stages gets an estimate, the cost split by the stage's tokens.
const tok = (input, output, cacheRead, cacheWrite) => ({ input, output, cacheRead, cacheWrite });
const estRow = (key, stage, tokens, extra = {}) => ({ type: "stage", at: at(9), session: 1, key, stage, label: `${stage}:1.1`, phase: stage, startedAt: at(1), endedAt: at(9), durationMs: 8000, measured: tokens !== null, outcome: "ok", result: { ok: true }, tokens, usd: null, ...extra });
const estLedger = hand(join(tmp, "est"), "20261208T120000000Z-5.jsonl", [
  { v: 1, type: "run", at: at(0), id: "est", repo: "x", pid: deadPid, driver: "autobuild" },
  estRow("s1", "spec", tok(100, 900, 5000, 0)), // 6000 tokens
  estRow("s2", "build", tok(0, 1000, 2000, 1000)), // 4000 tokens
  estRow("s3", "close", null), // no transcript: no tokens, so no estimate
  { type: "session", at: at(22), session: 1, sessionId: "x", task: "1.1", startedAt: at(0), endedAt: at(22), durationMs: 22000, usd: 7, stagesWithoutCost: 0, turns: 1, exit: 0, outcome: "ok", reason: "" },
  estRow("s4", "spec", tok(1, 1, 1, 1), { session: 2 }), // its session reported no cost: no estimate
  { type: "session", at: at(30), session: 2, sessionId: "y", task: "1.2", startedAt: at(23), endedAt: at(30), durationMs: 7000, usd: null, stagesWithoutCost: 0, turns: null, exit: 1, outcome: "cap:max-minutes", reason: "" },
  { type: "run-end", at: at(31), outcome: "done", exit: 0, reason: "", sessions: 2, usd: 7, sessionsWithoutCost: 1, stagesWithoutCost: 0, durationMs: 31000 },
]);
const estStages = readLedger(estLedger).stages;
check(estStages[0].usdEst === 4.2 && estStages[1].usdEst === 2.8 && estStages[2].usdEst === undefined && estStages[3].usdEst === undefined && estStages.every((x) => x.usd === null), `a session's cost is split over its stages by tokens as usdEst (${estStages.map((x) => x.usdEst).join(", ")}), and usd stays what was reported`);
sum = summarize([readLedger(estLedger)]);
const estOf = (name) => sum.stages.find((t) => t.stage === name);
check(estOf("spec").usdEst === 4.2 && estOf("spec").estimated === 1 && estOf("spec").n === 2 && estOf("build").usdEst === 2.8 && estOf("close").estimated === 0 && estOf("spec").priced === 0, "the summary adds the estimates up per stage and counts how many stages have one");
c = cli(ledgerCli, ["report", estLedger]);
console.log(c.out.split("\n").map((l) => `         ${l}`).join("\n"));
check(c.status === 0 && /\n  stage .* in tok\s+cost est\n/.test(c.out) && /\n  spec\s+2\s.*\s~\$4\.20\n/.test(c.out) && /\n  build\s+1\s.*\s~\$2\.80\n/.test(c.out) && /\n  close\s+1\s.*\s-\n/.test(c.out) && /cost est: each session's reported cost split over its stages/.test(c.out), "the report shows the estimate in a column marked est, and a dash for a stage with none");
sum = summarize([readLedger(L.path)]);
check(sum.stages.every((t) => t.estimated === 0) && !/cost est/.test(cli(ledgerCli, ["report", L.path]).out), "stages that reported their own cost get no estimate, and their report has no est column");

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);

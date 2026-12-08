#!/usr/bin/env node
// The run ledger of the build-loop driver: what each run, session and stage did, kept in the repo it built.
//
//   <repo>/.claude/scratch/build-loop/runs/<id>.jsonl     one file per autobuild run, appended as the run goes
//
//   node <plugin-root>/scripts/ledger.mjs report                  every run of the repo in cwd: stage outcomes, where
//                                                                 sessions stopped, refute lenses, reported cost
//   node <plugin-root>/scripts/ledger.mjs report --json           the same figures as one JSON document
//   node <plugin-root>/scripts/ledger.mjs export                  the runs as OpenTelemetry spans (OTLP/JSON) on stdout
//   node <plugin-root>/scripts/ledger.mjs export --out <file>     ... written to a file
//   node <plugin-root>/scripts/ledger.mjs export --endpoint <url> ... POSTed to an OTLP/HTTP receiver (<url>/v1/traces);
//                                                                 --header "Name: value" adds a request header
//   --repo <path>      another repo (default: cwd)
//   --dir <path>       a runs directory, when the ledgers are not under a repo
//   --last <n>         only the newest n runs
//   <file.jsonl> ...   those ledger files only
//
// Rows, one JSON object per line (v 1). Every row has "type" and "at" (ISO time written):
//   run          id, repo, branch, pid, driver, tasks, task, dryRun, maxCost, maxMinutes
//   stage-start  session, key, stage, label, phase, agentId
//   stage        the same, plus alias, model, effort, tokens {input, output, cacheRead, cacheWrite}, usd, tools,
//                toolTrail, startedAt, endedAt, durationMs, outcome, result
//                outcome: ok | fail | disputed | empty | died | cut (the session ended before the stage returned)
//   session      session, sessionId, task, startedAt, endedAt, durationMs, usd, turns, exit, outcome, reason
//                outcome: ok | stopped (the loop ended itself: no eligible row, a blocked build; "reason" says which)
//                         | cap:max-cost | cap:max-minutes | limit | failed | interrupted
//   run-end      outcome, exit, reason, sessions, usd, sessionsWithoutCost, durationMs
//                outcome: done | cap:max-cost | cap:max-minutes | failed | interrupted
// "usd" is what claude reported, and claude reports it once per session: a stage row carries null, and so does a
// session that was stopped before it could report. A total therefore says how many sessions it is missing.
//
// Until the stages run as their own processes, the writer learns about them from the Workflow journal and the agent
// transcripts under ~/.claude/projects. That layout is Claude Code internal and undocumented; the functions under
// "the Workflow run on disk" are the only ones here that know it, and the driver and the tracker read the ledger.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const runsDir = (repo) => join(repo, ".claude", "scratch", "build-loop", "runs");

// ---------- the Workflow run on disk ----------
const VALID_ID = /^[a-zA-Z0-9_-]+$/;
const oneLine = (v) => String(v ?? "").replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
const clip = (t, n) => (t.length <= n ? t : `${t.slice(0, n - 1)}…`);

/** A JSON-lines file as objects; a line that does not parse (the last one, half flushed) is left for the next read. */
function jsonLines(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const v = JSON.parse(line);
      if (v && typeof v === "object") out.push(v);
    } catch {}
  }
  return out;
}

/** The newest Workflow journal of a session of this repo, written since `since` (epoch ms). */
export function newestJournal(repo, since, home = homedir()) {
  const projects = join(home, ".claude", "projects");
  // The slug lowercases nothing by rule, but observed dirs lowercase the Windows drive letter; match case-insensitively.
  const want = repo.replace(/[^A-Za-z0-9]/g, "-").toLowerCase();
  const list = (p) => {
    try {
      return readdirSync(p);
    } catch {
      return [];
    }
  };
  let best = null;
  for (const proj of list(projects).filter((d) => d.toLowerCase() === want)) {
    for (const session of list(join(projects, proj))) {
      const wfRoot = join(projects, proj, session, "subagents", "workflows");
      for (const run of list(wfRoot)) {
        const j = join(wfRoot, run, "journal.jsonl");
        try {
          const m = statSync(j).mtimeMs;
          if (m >= since && (!best || m > best.mtime)) best = { path: j, mtime: m };
        } catch {}
      }
    }
  }
  return best ? best.path : null;
}

/** The stages a journal names, in start order. A stage's first terminal entry (result or failed) wins. */
export function journalStages(wfDir) {
  const stages = [];
  const byKey = new Map();
  for (const e of jsonLines(join(wfDir, "journal.jsonl"))) {
    if (typeof e.key !== "string") continue;
    const s = byKey.get(e.key);
    if (e.type === "started" && !s) {
      const stage = { key: e.key, agentId: typeof e.agentId === "string" ? e.agentId : null, label: oneLine(e.label ?? e.key.slice(0, 12)), phase: oneLine(e.phase), done: false, died: false, result: null };
      stages.push(stage);
      byKey.set(e.key, stage);
    } else if (e.type === "result" && s && !s.done) {
      Object.assign(s, { done: true, result: e.result ?? null });
    } else if (e.type === "failed" && s && !s.done) {
      // The stage died before it returned (a session limit, an API error): finished, with no result.
      Object.assign(s, { done: true, died: true });
    }
  }
  return stages;
}

/** What an agent transcript says about its stage: times, model, effort, tokens and tool calls. */
export function transcriptFacts(file) {
  const f = { first: null, last: null, model: null, effort: null, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, tools: 0, toolTrail: [] };
  const models = new Set();
  const efforts = new Set();
  const outById = new Map();
  const inSeen = new Set();
  for (const e of jsonLines(file)) {
    const at = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : NaN;
    if (Number.isFinite(at)) {
      f.first = f.first ?? at;
      f.last = at;
    }
    const msg = e.message && typeof e.message === "object" ? e.message : {};
    if (e.type === "assistant") {
      // `<synthetic>` is the client's own message when a call fails, not a model.
      if (typeof msg.model === "string" && msg.model !== "<synthetic>") models.add(oneLine(msg.model));
      if (typeof e.effort === "string") efforts.add(oneLine(e.effort));
      const u = msg.usage && typeof msg.usage === "object" ? msg.usage : {};
      const num = (v) => (typeof v === "number" ? v : 0);
      // A streamed response is written several times under one message id: output tokens grow, the rest repeat.
      const id = typeof msg.id === "string" ? msg.id : null;
      const prev = id ? (outById.get(id) ?? 0) : 0;
      if (num(u.output_tokens) > prev || !id) {
        f.tokens.output += num(u.output_tokens) - prev;
        if (id) outById.set(id, num(u.output_tokens));
      }
      if (typeof u.input_tokens === "number" && !(id && inSeen.has(id))) {
        if (id) inSeen.add(id);
        f.tokens.input += u.input_tokens;
        f.tokens.cacheRead += num(u.cache_read_input_tokens);
        f.tokens.cacheWrite += num(u.cache_creation_input_tokens);
      }
    }
    for (const b of Array.isArray(msg.content) ? msg.content : []) {
      if (!b || b.type !== "tool_use" || b.name === "SubagentHandback") continue;
      f.tools += 1;
      const i = b.input && typeof b.input === "object" ? b.input : {};
      const arg = [i.command, i.file_path, i.pattern, i.description, i.skill].find((v) => typeof v === "string");
      if (f.toolTrail.length < 14) f.toolTrail.push(`${oneLine(b.name ?? "?")}${arg ? ` ${clip(oneLine(arg), 56)}` : ""}`);
    }
  }
  f.model = [...models].join(", ") || null;
  f.effort = [...efforts].join(", ") || null;
  return f;
}

const aliasOf = (model) => ["fable", "opus", "sonnet", "haiku"].find((a) => String(model ?? "").toLowerCase().includes(a)) ?? null;

/** How a finished stage came out, read off what it returned. */
export function outcomeOf(stage) {
  if (stage.died) return "died";
  const r = stage.result;
  if (r === null || r === undefined) return "empty";
  if (typeof r === "object" && (r.verdict === "fail" || r.ok === false)) return "fail";
  // A fix round that left findings for the arbiter: neither a pass nor a failure.
  if (typeof r === "object" && Array.isArray(r.notFixed) && r.notFixed.length) return "disputed";
  return "ok";
}

const iso = (ms) => new Date(ms).toISOString();
const stageName = (label) => String(label).split(":")[0];

/** The ledger row of a stage that is over: it returned, it died, or (isCut) its session ended first. */
function stageRow(wfDir, s, session, isCut) {
  const valid = s.agentId && VALID_ID.test(s.agentId);
  const facts = transcriptFacts(valid ? join(wfDir, `agent-${s.agentId}.jsonl`) : "");
  let alias = null;
  if (valid) {
    try {
      const meta = JSON.parse(readFileSync(join(wfDir, `agent-${s.agentId}.meta.json`), "utf8"));
      if (typeof meta.model === "string" && oneLine(meta.model)) alias = oneLine(meta.model);
    } catch {}
  }
  const now = Date.now();
  const startedAt = facts.first ?? now;
  const endedAt = Math.max(startedAt, facts.last ?? now);
  return {
    type: "stage",
    at: iso(now),
    session,
    key: s.key,
    stage: stageName(s.label),
    label: s.label,
    phase: s.phase,
    agentId: s.agentId,
    alias: alias ?? aliasOf(facts.model),
    model: facts.model,
    effort: facts.effort,
    tokens: facts.tokens,
    usd: null,
    tools: facts.tools,
    toolTrail: facts.toolTrail,
    startedAt: iso(startedAt),
    endedAt: iso(endedAt),
    durationMs: endedAt - startedAt,
    outcome: isCut ? "cut" : outcomeOf(s),
    result: isCut ? null : s.result,
  };
}

// ---------- writing ----------
/**
 * Starts a run's ledger and returns its writer. `session(n, since)` opens session n and returns `{ tick, close }`:
 * tick() appends the rows of stages that started or ended since the last call and returns them; close(info) appends a
 * `cut` row for every stage still open, then the session row. `end(info)` writes the run-end row once, closing a
 * session that is still open with the run's outcome first, so it is safe to call from an exit handler.
 */
export function openLedger(repo, meta, home = homedir()) {
  const dir = runsDir(repo);
  mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  // To the millisecond, so the names of a repo's ledgers sort in the order the runs started.
  const id = `${iso(t0).replace(/[-:.]/g, "")}-${process.pid}`;
  const path = join(dir, `${id}.jsonl`);
  const add = (row) => {
    appendFileSync(path, JSON.stringify(row) + "\n", "utf8");
    return row;
  };
  add({ v: 1, type: "run", at: iso(t0), id, repo, pid: process.pid, ...meta });
  const sessions = [];
  let open = null;
  let ended = false;

  function session(n, since) {
    const startedAt = Date.now();
    let wfDir = null;
    const started = new Map(); // key -> the stage as last read
    const over = new Set();
    let task = null;
    const tick = () => {
      if (!wfDir) {
        const j = newestJournal(repo, since, home);
        if (!j) return [];
        wfDir = dirname(j);
      }
      const rows = [];
      for (const s of journalStages(wfDir)) {
        if (!started.has(s.key)) rows.push(add({ type: "stage-start", at: iso(Date.now()), session: n, key: s.key, stage: stageName(s.label), label: s.label, phase: s.phase, agentId: s.agentId }));
        started.set(s.key, s);
        if (s.done && !over.has(s.key)) {
          over.add(s.key);
          rows.push(add(stageRow(wfDir, s, n, false)));
          if (stageName(s.label) === "plan" && s.result && typeof s.result.taskId === "string") task = s.result.taskId;
        }
      }
      return rows;
    };
    const close = (info) => {
      if (open !== me) return [];
      open = null;
      const rows = tick();
      for (const s of started.values()) if (!over.has(s.key)) rows.push(add(stageRow(wfDir, s, n, true)));
      const endedAt = info.endedAt ?? Date.now();
      const row = add({
        type: "session",
        at: iso(Date.now()),
        session: n,
        sessionId: info.sessionId ?? null,
        task,
        startedAt: iso(startedAt),
        endedAt: iso(endedAt),
        durationMs: endedAt - startedAt,
        usd: typeof info.usd === "number" && Number.isFinite(info.usd) ? info.usd : null,
        turns: info.turns ?? null,
        exit: info.exit ?? null,
        outcome: info.outcome,
        reason: info.reason ?? "",
      });
      sessions.push(row);
      return [...rows, row];
    };
    const me = { tick, close };
    open = me;
    return me;
  }

  function end(info) {
    if (ended) return null;
    ended = true;
    if (open) open.close({ outcome: info.outcome, reason: info.reason });
    const costs = sessions.map((s) => s.usd).filter((u) => u !== null);
    return add({
      type: "run-end",
      at: iso(Date.now()),
      outcome: info.outcome,
      exit: info.exit,
      reason: info.reason ?? "",
      sessions: sessions.length,
      usd: Number(costs.reduce((a, b) => a + b, 0).toFixed(4)),
      sessionsWithoutCost: sessions.length - costs.length,
      durationMs: Date.now() - t0,
    });
  }
  return { id, path, session, end };
}

// ---------- reading ----------
/** One ledger file folded: its run row, its sessions, its stages in start order (`open` until their stage row), its end. */
export function readLedger(file) {
  const rows = jsonLines(file);
  const run = rows.find((r) => r.type === "run") ?? null;
  const stages = [];
  const byKey = new Map();
  for (const r of rows) {
    const k = `${r.session}/${r.key}`;
    if (r.type === "stage-start" && !byKey.has(k)) {
      const s = { ...r, type: "stage", open: true, startedAt: r.at };
      byKey.set(k, s);
      stages.push(s);
    } else if (r.type === "stage") {
      const s = byKey.get(k);
      if (s) Object.assign(s, r, { open: false });
      else {
        const alone = { ...r, open: false };
        byKey.set(k, alone);
        stages.push(alone);
      }
    }
  }
  return {
    file,
    id: run?.id ?? basename(file, ".jsonl"),
    run,
    sessions: rows.filter((r) => r.type === "session"),
    stages,
    end: rows.find((r) => r.type === "run-end") ?? null,
    lastAt: rows.length ? rows[rows.length - 1].at : null,
  };
}

/** The ledger files of a runs directory, oldest first (their names start with the run's start time). */
export function ledgerFiles(dir) {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .sort()
      .map((f) => join(dir, f));
  } catch {
    return [];
  }
}

// ---------- report ----------
const median = (list) => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
};
const STAGE_OUTCOMES = ["ok", "fail", "disputed", "empty", "died", "cut"];

/**
 * The figures of `ledger report` over folded ledgers. A session that did not end "ok" is "stopped", and is attributed
 * to the stage that was cut or died in it, or else to the last stage that failed in it. A refute that fails and is
 * then fixed is the loop working, so it counts in the stage table and not as a stopped session.
 */
export function summarize(ledgers) {
  const stageTable = new Map();
  const lenses = new Map();
  const stopped = [];
  let usd = 0;
  let sessions = 0;
  let sessionsWithoutCost = 0;
  const runs = [];
  for (const l of ledgers) {
    const done = l.stages.filter((s) => !s.open);
    for (const s of done) {
      const t = stageTable.get(s.stage) ?? { stage: s.stage, n: 0, ...Object.fromEntries(STAGE_OUTCOMES.map((o) => [o, 0])), durations: [], outputTokens: 0, inputTokens: 0 };
      t.n += 1;
      t[s.outcome] = (t[s.outcome] ?? 0) + 1;
      t.durations.push(s.durationMs ?? 0);
      t.outputTokens += s.tokens?.output ?? 0;
      t.inputTokens += (s.tokens?.input ?? 0) + (s.tokens?.cacheRead ?? 0) + (s.tokens?.cacheWrite ?? 0);
      stageTable.set(s.stage, t);
      if (s.stage === "refute" && s.outcome !== "cut") {
        const lens = String(s.label).split(":")[1] ?? "?";
        const x = lenses.get(lens) ?? { lens, n: 0, failed: 0, blocking: 0 };
        x.n += 1;
        if (s.outcome === "fail") x.failed += 1;
        x.blocking += Array.isArray(s.result?.blocking) ? s.result.blocking.length : 0;
        lenses.set(lens, x);
      }
    }
    for (const ses of l.sessions) {
      sessions += 1;
      if (ses.usd === null || ses.usd === undefined) sessionsWithoutCost += 1;
      else usd += ses.usd;
      const mine = done.filter((s) => s.session === ses.session);
      if (ses.outcome === "ok") continue;
      const last = (...outcomes) => [...mine].reverse().find((s) => outcomes.includes(s.outcome));
      const at = last("cut", "died") ?? last("fail", "empty") ?? null;
      stopped.push({ run: l.id, session: ses.session, task: ses.task ?? null, outcome: ses.outcome, stage: at?.stage ?? null, label: at?.label ?? null, stageOutcome: at?.outcome ?? null, reason: ses.reason ?? "" });
    }
    runs.push({
      id: l.id,
      sessions: l.sessions.length,
      stages: done.length,
      outcome: l.end?.outcome ?? "unfinished",
      reason: l.end?.reason ?? "",
      usd: l.end?.usd ?? null,
      sessionsWithoutCost: l.end?.sessionsWithoutCost ?? null,
      durationMs: l.end?.durationMs ?? null,
    });
  }
  const where = new Map();
  for (const s of stopped) {
    const k = `${s.outcome} at ${s.stage ?? "no stage"}`;
    where.set(k, (where.get(k) ?? 0) + 1);
  }
  return {
    runs,
    sessions,
    usd: Number(usd.toFixed(4)),
    sessionsWithoutCost,
    stages: [...stageTable.values()].map(({ durations, ...t }) => ({ ...t, medianMs: median(durations) })),
    stopped,
    stoppedBy: [...where.entries()].map(([what, n]) => ({ what, n })).sort((a, b) => b.n - a.n),
    lenses: [...lenses.values()].sort((a, b) => b.blocking - a.blocking),
  };
}

const clock = (ms) => {
  if (ms === null || ms === undefined) return "-";
  const sec = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
};
function table(head, rows) {
  const all = [head, ...rows].map((r) => r.map((c) => String(c ?? "-")));
  const width = head.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  // The first column is a name; the rest are figures, set to the right.
  return all.map((r) => "  " + r.map((c, i) => (i === 0 ? c.padEnd(width[i]) : c.padStart(width[i]))).join("  ").trimEnd()).join("\n");
}

export function reportText(sum, where) {
  const out = [];
  const stages = sum.runs.reduce((n, r) => n + r.stages, 0);
  out.push(`ledger report: ${sum.runs.length} run(s), ${sum.sessions} session(s), ${stages} stage(s) in ${where}`);
  out.push(`reported cost: $${sum.usd.toFixed(2)} over ${sum.sessions - sum.sessionsWithoutCost} session(s)${sum.sessionsWithoutCost ? `; ${sum.sessionsWithoutCost} session(s) reported none, so the total misses them` : ""}`);
  out.push("", "Runs");
  out.push(table(["run", "sessions", "stages", "time", "cost", "outcome"], sum.runs.map((r) => [r.id, r.sessions, r.stages, clock(r.durationMs), r.usd === null ? "-" : `$${r.usd.toFixed(2)}${r.sessionsWithoutCost ? "+?" : ""}`, r.outcome])));
  if (sum.stages.length) {
    out.push("", "Stages");
    out.push(
      table(
        ["stage", "n", ...STAGE_OUTCOMES, "median", "out tok", "in tok"],
        sum.stages.map((t) => [t.stage, t.n, ...STAGE_OUTCOMES.map((o) => t[o] || "."), clock(t.medianMs), t.outputTokens, t.inputTokens]),
      ),
    );
  }
  out.push("", `Where sessions stopped: ${sum.stopped.length} of ${sum.sessions}`);
  if (sum.stoppedBy.length) out.push(table(["what", "n"], sum.stoppedBy.map((w) => [w.what, w.n])));
  for (const s of sum.stopped) out.push(`  ${s.run} session ${s.session}${s.task ? ` task ${s.task}` : ""}: ${s.outcome}${s.label ? ` at ${s.label} (${s.stageOutcome})` : ""}${s.reason ? ` - ${clip(oneLine(s.reason), 120)}` : ""}`);
  if (sum.lenses.length) {
    out.push("", "Refute lenses");
    out.push(table(["lens", "n", "failed", "blocking findings"], sum.lenses.map((x) => [x.lens, x.n, x.failed, x.blocking])));
  }
  return out.join("\n");
}

// ---------- OpenTelemetry export (OTLP/JSON) ----------
// Encoding per the OTLP spec: ids are hex strings, enums are integers, 64-bit integers and times are decimal strings.
const SPAN_KIND_INTERNAL = 1;
const STATUS_CODE_ERROR = 2;
const hex = (text, n) => createHash("sha256").update(text).digest("hex").slice(0, n);
const nanos = (isoTime) => `${BigInt(Date.parse(isoTime)) * 1000000n}`;
const attrs = (obj) =>
  Object.entries(obj)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([key, v]) => ({ key, value: typeof v === "boolean" ? { boolValue: v } : typeof v === "number" ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }) : { stringValue: String(v) } }));

/** The ledgers as one ExportTraceServiceRequest: a trace per run, a span per run, session and finished stage. */
export function toOtlp(ledgers) {
  const spans = [];
  for (const l of ledgers) {
    if (!l.run) continue;
    const traceId = hex(l.id, 32);
    const span = (idText, parent, name, start, end, isError, message, a) => ({
      traceId,
      spanId: hex(`${l.id}/${idText}`, 16),
      ...(parent ? { parentSpanId: hex(`${l.id}/${parent}`, 16) } : {}),
      name,
      kind: SPAN_KIND_INTERNAL,
      startTimeUnixNano: nanos(start),
      endTimeUnixNano: nanos(end),
      attributes: attrs(a),
      ...(isError ? { status: { code: STATUS_CODE_ERROR, message } } : {}),
    });
    // A run with no run-end row (the driver was killed) ends at its last row.
    const runOutcome = l.end?.outcome ?? "unfinished";
    spans.push(
      span("run", null, "build-loop run", l.run.at, l.end?.at ?? l.lastAt, runOutcome !== "done", runOutcome, {
        "buildloop.run": l.id,
        "buildloop.outcome": runOutcome,
        "buildloop.reason": l.end?.reason,
        "buildloop.exit_code": l.end?.exit,
        "buildloop.cost_usd": l.end?.usd,
        "buildloop.sessions_without_cost": l.end?.sessionsWithoutCost,
        "buildloop.branch": l.run.branch,
      }),
    );
    for (const s of l.sessions)
      spans.push(
        span(`session/${s.session}`, "run", `session ${s.session}`, s.startedAt, s.endedAt, s.outcome !== "ok", s.outcome, {
          "buildloop.session": s.session,
          "buildloop.session_id": s.sessionId,
          "buildloop.task": s.task,
          "buildloop.outcome": s.outcome,
          "buildloop.reason": s.reason,
          "buildloop.cost_usd": s.usd,
          "buildloop.turns": s.turns,
        }),
      );
    for (const s of l.stages) {
      if (s.open) continue;
      // The session span is the parent when the session has a row; a stage of a killed run hangs off the run.
      const parent = l.sessions.some((x) => x.session === s.session) ? `session/${s.session}` : "run";
      spans.push(
        span(`stage/${s.session}/${s.key}`, parent, s.label, s.startedAt, s.endedAt, ["fail", "empty", "died", "cut"].includes(s.outcome), s.outcome, {
          "buildloop.stage": s.stage,
          "buildloop.phase": s.phase,
          "buildloop.outcome": s.outcome,
          "buildloop.model_alias": s.alias,
          "buildloop.effort": s.effort,
          "buildloop.tools": s.tools,
          "buildloop.cache_read_tokens": s.tokens?.cacheRead,
          "buildloop.cache_write_tokens": s.tokens?.cacheWrite,
          "gen_ai.request.model": s.model,
          "gen_ai.usage.input_tokens": s.tokens?.input,
          "gen_ai.usage.output_tokens": s.tokens?.output,
        }),
      );
    }
  }
  return { resourceSpans: [{ resource: { attributes: attrs({ "service.name": "alon-skills.build-loop" }) }, scopeSpans: [{ scope: { name: "alon-skills/ledger", version: "1" }, spans }] }] };
}

// ---------- command line ----------
async function main(argv) {
  const [cmd, ...rest] = argv;
  const flag = (name) => rest.includes(name);
  const VALUED = ["--repo", "--dir", "--last", "--out", "--endpoint", "--header"];
  const val = (name, dflt) => {
    const i = rest.indexOf(name);
    return i >= 0 && i + 1 < rest.length ? rest[i + 1] : dflt;
  };
  const isHelp = argv.includes("--help") || argv.includes("-h");
  if (isHelp || !["report", "export"].includes(cmd)) {
    // The comment block under the shebang, up to its first non-comment line.
    const src = readFileSync(new URL(import.meta.url)).toString().split(/\r?\n/);
    console.log(src.slice(1, src.findIndex((l, i) => i > 0 && !l.startsWith("//"))).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
    return isHelp ? 0 : 2;
  }
  const named = rest.filter((a, i) => !a.startsWith("--") && !VALUED.includes(rest[i - 1]));
  const dir = resolve(val("--dir", runsDir(resolve(val("--repo", process.cwd())))));
  let files = named.length ? named.map((f) => resolve(f)) : ledgerFiles(dir);
  const missing = files.filter((f) => !existsSync(f));
  if (missing.length) {
    console.error(`no such ledger: ${missing.join(", ")}`);
    return 2;
  }
  const last = Number(val("--last", "0"));
  if (Number.isInteger(last) && last > 0) files = files.slice(-last);
  const where = named.length ? `${files.length} file(s)` : dir;
  if (!files.length) {
    console.error(`no ledgers in ${dir}; scripts/autobuild.mjs writes one per run`);
    return 2;
  }
  const ledgers = files.map(readLedger);

  if (cmd === "report") {
    const sum = summarize(ledgers);
    console.log(flag("--json") ? JSON.stringify(sum, null, 2) : reportText(sum, where));
    return 0;
  }
  const doc = toOtlp(ledgers);
  const n = doc.resourceSpans[0].scopeSpans[0].spans.length;
  const body = JSON.stringify(doc);
  const out = val("--out", "");
  const endpoint = val("--endpoint", "");
  if (out) {
    writeFileSync(resolve(out), body, "utf8");
    console.error(`${n} span(s) from ${files.length} run(s) -> ${resolve(out)}`);
  }
  if (endpoint) {
    const url = /\/v1\/traces\/?$/.test(endpoint) ? endpoint : `${endpoint.replace(/\/+$/, "")}/v1/traces`;
    const headers = { "Content-Type": "application/json" };
    rest.forEach((a, i) => {
      const m = a === "--header" ? /^([^:]+):\s*(.*)$/.exec(rest[i + 1] ?? "") : null;
      if (m) headers[m[1].trim()] = m[2];
    });
    let res;
    try {
      res = await fetch(url, { method: "POST", headers, body });
    } catch (e) {
      console.error(`could not reach ${url}: ${e.cause?.message ?? e.message}`);
      return 1;
    }
    console.error(`${n} span(s) from ${files.length} run(s) -> ${url}: HTTP ${res.status}`);
    if (!res.ok) {
      console.error(clip(oneLine(await res.text()), 300));
      return 1;
    }
  }
  if (!out && !endpoint) console.log(body);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(await main(process.argv.slice(2)));

#!/usr/bin/env node
// The run ledger of the build-loop driver: what each run, session and stage did, kept in the repo it built.
//
//   <repo>/.claude/scratch/build-loop/runs/<id>.jsonl     one file per autobuild run, appended as the run goes
//
//   node <plugin-root>/scripts/ledger.mjs report                  every run of the repo in cwd: stage outcomes, where
//                                                                 sessions stopped, refute lenses, reported cost, and
//                                                                 a cost per stage (reported, or "cost est")
//   node <plugin-root>/scripts/ledger.mjs report --json           the same figures as one JSON document
//   node <plugin-root>/scripts/ledger.mjs summary                 what may leave this PC: counts, cost, times and a
//                                                                 cause code per stop, as JSON. "report --json" is not
//                                                                 safe to share: its "reason" is free text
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
//                toolTrail, startedAt, endedAt, durationMs, measured, outcome, result
//                outcome: ok | fail | disputed | empty | died | cut (the session ended before the stage returned)
//                measured false: the stage's transcript could not be read, so tokens, tools and durationMs are null
//                and both times are when the row was written
//                "key" joins a stage's two rows: any id that is unique within its session. agentId, alias and
//                toolTrail are what this writer happens to know; a reader must not need them.
//                A writer that runs each stage as its own process (session(n, since, true), then stageStart and
//                stageEnd) is told the figures instead of reading them: usd is what that process reported, "turns"
//                is added, tools is null and agentId is null.
//   session      session, sessionId, task, startedAt, endedAt, durationMs, usd, stagesWithoutCost, turns, exit,
//                outcome, reason
//                outcome: ok | stopped (the loop ended itself: no eligible row, a blocked build; "reason" says which)
//                         | cap:max-cost | cap:max-minutes | limit | failed | interrupted
//   run-end      outcome, exit, reason, sessions, usd, sessionsWithoutCost, stagesWithoutCost, durationMs
//                outcome: done | cap:max-cost | cap:max-minutes | gate:usage (the driver's usage gate refused
//                         the next session) | failed | interrupted
// "usd" is what claude reported, and claude reports it once per process: a stage of a Workflow session carries
// null, a stage that ran as its own process carries its own cost, and a session that was stopped before it could
// report carries null. A total therefore says how many sessions it is missing. A session whose usd is the sum its
// stages reported can be short in a second way: a stage that died or was cut reported nothing, and the sum leaves
// it out. stagesWithoutCost counts those stages (0 for a session that reported its own cost, or none at all).
// A stage of a Workflow session still gets a cost when the ledger is read: "usdEst", an estimate, is the session's usd
// split over its stages by their share of the tokens (input, output, cache read and cache write, counted alike).
// Neither the Workflow journal nor an agent transcript holds a cost (looked at 2026-12-15), so this is the best a
// reader has: it ignores that models and token kinds are priced differently, and it spreads the launching session's
// own small share over the stages. It is not written to the file, so ledgers from before it get it too. The report
// shows it under "cost est", apart from the "cost" stages reported themselves.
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
export const oneLine = (v) => String(v ?? "").replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
export const clip = (t, n) => (t.length <= n ? t : `${t.slice(0, n - 1)}…`);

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

/** The newest Workflow journal of a session of this repo, written since `since` (epoch ms); `skip` holds run directories to pass over. */
export function newestJournal(repo, since, home = homedir(), skip = new Set()) {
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
        if (skip.has(dirname(j))) continue;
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
  // A verify that ran no check, or passed with a failure named, blocks the row (verifyProblems in workflows/build-loop.js).
  if (typeof r === "object" && Array.isArray(r.ran) && (!r.ran.length || r.failures?.length)) return "fail";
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
  // No transcript to read (it is gone, or the agent id is not one): the figures are unknown, not zero.
  const measured = facts.first !== null;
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
    tokens: measured ? facts.tokens : null,
    usd: null,
    tools: measured ? facts.tools : null,
    toolTrail: facts.toolTrail,
    startedAt: iso(startedAt),
    endedAt: iso(endedAt),
    durationMs: measured ? endedAt - startedAt : null,
    measured,
    outcome: isCut ? "cut" : outcomeOf(s),
    result: isCut ? null : s.result,
  };
}

/** The ledger row of a stage whose writer ran it itself: `f` is what that process reported, or { outcome: "cut" }. */
function ownStageRow(s, session, f) {
  const now = Date.now();
  const endedAt = Math.max(s.startedAt, typeof f.endedAt === "number" ? f.endedAt : now);
  const isCut = f.outcome === "cut";
  const died = f.died === true;
  const result = isCut || died ? null : (f.result ?? null);
  const model = typeof f.model === "string" && oneLine(f.model) ? oneLine(f.model) : null;
  return {
    type: "stage",
    at: iso(now),
    session,
    key: s.key,
    stage: stageName(s.label),
    label: s.label,
    phase: s.phase,
    agentId: null,
    alias: typeof f.alias === "string" && oneLine(f.alias) ? oneLine(f.alias) : aliasOf(model),
    model,
    effort: typeof f.effort === "string" ? oneLine(f.effort) : null,
    tokens: f.tokens && typeof f.tokens === "object" ? f.tokens : null,
    usd: typeof f.usd === "number" && Number.isFinite(f.usd) ? f.usd : null,
    tools: null,
    toolTrail: [],
    turns: typeof f.turns === "number" ? f.turns : null,
    startedAt: iso(s.startedAt),
    endedAt: iso(endedAt),
    durationMs: endedAt - s.startedAt,
    measured: true,
    outcome: isCut ? "cut" : outcomeOf({ died, result }),
    result,
  };
}

// ---------- writing ----------
/**
 * Starts a run's ledger and returns its writer. `session(n, since)` opens session n and returns `{ tick, close }`:
 * tick() appends the rows of stages that started or ended since the last call and returns them; close(info) appends a
 * `cut` row for every stage still open, then the session row. `end(info)` writes the run-end row once, closing a
 * session that is still open with the run's outcome first, so it is safe to call from an exit handler.
 *
 * A writer that runs each stage as its own process opens its sessions with `session(n, since, true)`: no Workflow
 * journal is looked for, and the writer appends the stages itself with `stageStart({ key, label, phase })` and
 * `stageEnd(key, facts)` (facts: result, died, model, alias, effort, tokens, usd, turns, endedAt). Such a session's
 * usd defaults to the sum its stages reported. `dir` puts the ledger somewhere other than under the repo, for a
 * driver whose repo is not on this machine.
 */
export function openLedger(repo, meta, home = homedir(), dir = runsDir(repo)) {
  mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  // To the millisecond, so the names of a repo's ledgers sort in the order the runs started.
  const id = `${iso(t0).replace(/[-:.]/g, "")}-${process.pid}`;
  const path = join(dir, `${id}.jsonl`);
  // An append that failed may have left part of a row behind: the next one starts on a line of its own, so it
  // cannot be fused with the fragment and lost with it.
  let isTorn = false;
  const add = (row) => {
    try {
      appendFileSync(path, (isTorn ? "\n" : "") + JSON.stringify(row) + "\n", "utf8");
      isTorn = false;
    } catch (e) {
      isTorn = true;
      throw e;
    }
    return row;
  };
  add({ ...meta, v: 1, type: "run", at: iso(t0), id, repo, pid: process.pid });
  const sessions = [];
  const claimed = new Set(); // the Workflow runs earlier sessions of this run read, never a later session's
  let open = null;
  let ended = false;

  function session(n, since, ownStages = false) {
    const startedAt = Date.now();
    let stageUsd = null; // what the stages of an ownStages session reported, summed
    let unpriced = 0; // how many of them reported no cost
    let wfDir = null;
    const started = new Map(); // key -> the stage as last read
    const over = new Set();
    let task = null;
    // A row is marked written only after its append returned, so one that failed is tried again on the next call.
    const tick = () => {
      if (ownStages) return [];
      if (!wfDir) {
        const j = newestJournal(repo, since, home, claimed);
        if (!j) return [];
        wfDir = dirname(j);
        claimed.add(wfDir);
      }
      const rows = [];
      for (const s of journalStages(wfDir)) {
        if (!started.has(s.key)) rows.push(add({ type: "stage-start", at: iso(Date.now()), session: n, key: s.key, stage: stageName(s.label), label: s.label, phase: s.phase, agentId: s.agentId }));
        started.set(s.key, s);
        if (s.done && !over.has(s.key)) {
          rows.push(add(stageRow(wfDir, s, n, false)));
          over.add(s.key);
          if (stageName(s.label) === "plan" && s.result && typeof s.result.taskId === "string") task = oneLine(s.result.taskId);
        }
      }
      return rows;
    };
    const stageStart = ({ key, label, phase }) => {
      if (!ownStages || open !== me || started.has(key)) return null;
      const s = { key, label: oneLine(label ?? key), phase: oneLine(phase), startedAt: Date.now() };
      const row = add({ type: "stage-start", at: iso(s.startedAt), session: n, key, stage: stageName(s.label), label: s.label, phase: s.phase, agentId: null });
      started.set(key, s);
      return row;
    };
    const stageEnd = (key, facts = {}) => {
      const s = started.get(key);
      if (!ownStages || !s || over.has(key)) return null;
      const row = add(ownStageRow(s, n, facts));
      over.add(key);
      if (row.usd !== null) stageUsd = (stageUsd ?? 0) + row.usd;
      else unpriced += 1;
      if (row.stage === "plan" && row.result && typeof row.result.taskId === "string") task = oneLine(row.result.taskId);
      return row;
    };
    const close = (info) => {
      if (open !== me) return [];
      const rows = tick();
      for (const s of started.values()) {
        if (over.has(s.key)) continue;
        rows.push(add(ownStages ? ownStageRow(s, n, { outcome: "cut" }) : stageRow(wfDir, s, n, true)));
        over.add(s.key);
        if (ownStages) unpriced += 1;
      }
      const endedAt = info.endedAt ?? Date.now();
      const hasOwnCost = typeof info.usd === "number" && Number.isFinite(info.usd);
      const row = add({
        type: "session",
        at: iso(Date.now()),
        session: n,
        sessionId: info.sessionId ?? null,
        task,
        startedAt: iso(startedAt),
        endedAt: iso(endedAt),
        durationMs: endedAt - startedAt,
        usd: hasOwnCost ? info.usd : stageUsd === null ? null : Number(stageUsd.toFixed(6)),
        // Only a usd that is a sum of stage costs can be short of a stage.
        stagesWithoutCost: !hasOwnCost && stageUsd !== null ? unpriced : 0,
        turns: info.turns ?? null,
        exit: info.exit ?? null,
        outcome: info.outcome,
        reason: info.reason ?? "",
      });
      sessions.push(row);
      open = null;
      return [...rows, row];
    };
    const me = { tick, close, stageStart, stageEnd };
    open = me;
    return me;
  }

  function end(info) {
    if (ended) return null;
    if (open) open.close({ outcome: info.outcome, reason: info.reason });
    const costs = sessions.map((s) => s.usd).filter((u) => u !== null);
    const row = add({
      type: "run-end",
      at: iso(Date.now()),
      outcome: info.outcome,
      exit: info.exit,
      reason: info.reason ?? "",
      sessions: sessions.length,
      usd: Number(costs.reduce((a, b) => a + b, 0).toFixed(4)),
      sessionsWithoutCost: sessions.length - costs.length,
      stagesWithoutCost: sessions.reduce((n, s) => n + s.stagesWithoutCost, 0),
      durationMs: Date.now() - t0,
    });
    ended = true;
    return row;
  }
  return { id, path, session, end };
}

// ---------- reading ----------
/** Whether a process with this pid exists on this machine (one it may not signal still exists). */
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

/**
 * One ledger file folded: its run row, its sessions, its stages in start order (`open` until their stage row), its
 * end. `live` says the run is still going: no run-end row yet and the driver's process still exists. A ledger with
 * neither (the driver was killed) is over, and its open stages will never close.
 */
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
  const end = rows.find((r) => r.type === "run-end") ?? null;
  const sessions = rows.filter((r) => r.type === "session");
  // usdEst: a session that reported one cost for all its stages has it split over them by tokens (see the header).
  const tokenCount = (s) => (s.tokens ? ["input", "output", "cacheRead", "cacheWrite"].reduce((n, k) => n + (typeof s.tokens[k] === "number" ? s.tokens[k] : 0), 0) : 0);
  for (const ses of sessions) {
    if (typeof ses.usd !== "number") continue;
    const mine = stages.filter((s) => s.session === ses.session && !s.open);
    const total = mine.reduce((n, s) => n + tokenCount(s), 0);
    if (!total || mine.some((s) => typeof s.usd === "number")) continue; // its stages reported their own cost
    for (const s of mine) if (tokenCount(s)) s.usdEst = Number(((ses.usd * tokenCount(s)) / total).toFixed(4));
  }
  return {
    file,
    id: run?.id ?? basename(file, ".jsonl"),
    run,
    sessions,
    stages,
    end,
    live: !end && pidAlive(run?.pid),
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
 * The figures of `ledger report` over folded ledgers. A session that did not end "ok" is listed, attributed to the
 * stage that was cut or died in it, or else to its last stage that failed, as long as no stage that started after
 * that one came back ok (a refute that fails and is then fixed is the loop working, not where the session stopped).
 * A session nothing points at carries no stage: its reason line says why it ended.
 */
export function summarize(ledgers) {
  const stageTable = new Map();
  const lenses = new Map();
  const stopped = [];
  let usd = 0;
  let sessions = 0;
  let sessionsWithoutCost = 0;
  let stagesWithoutCost = 0;
  const runs = [];
  for (const l of ledgers) {
    const done = l.stages.filter((s) => !s.open);
    for (const s of done) {
      const t = stageTable.get(s.stage) ?? { stage: s.stage, n: 0, ...Object.fromEntries(STAGE_OUTCOMES.map((o) => [o, 0])), durations: [], outputTokens: 0, inputTokens: 0, usd: 0, priced: 0, usdEst: 0, estimated: 0 };
      t.n += 1;
      t[s.outcome] = (t[s.outcome] ?? 0) + 1;
      if (typeof s.durationMs === "number") t.durations.push(s.durationMs);
      t.outputTokens += s.tokens?.output ?? 0;
      t.inputTokens += (s.tokens?.input ?? 0) + (s.tokens?.cacheRead ?? 0) + (s.tokens?.cacheWrite ?? 0);
      // Only a stage that ran as its own process reported a cost; "priced" says how many of the n did.
      if (typeof s.usd === "number") {
        t.usd += s.usd;
        t.priced += 1;
      }
      // A stage of a Workflow session carries an estimate instead (readLedger's usdEst); "estimated" counts them.
      if (typeof s.usdEst === "number") {
        t.usdEst += s.usdEst;
        t.estimated += 1;
      }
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
      stagesWithoutCost += ses.stagesWithoutCost ?? 0; // a ledger from before the field has none
      const mine = done.filter((s) => s.session === ses.session);
      if (ses.outcome === "ok") continue;
      const lastIndex = (...outcomes) => mine.findLastIndex((s) => outcomes.includes(s.outcome));
      let at = mine[lastIndex("cut", "died")] ?? null;
      if (!at) {
        const i = lastIndex("fail", "empty");
        if (i >= 0 && !mine.slice(i + 1).some((s) => s.outcome === "ok")) at = mine[i];
      }
      stopped.push({ run: l.id, at: ses.startedAt ?? l.run?.at ?? null, session: ses.session, task: ses.task ?? null, outcome: ses.outcome, stage: at?.stage ?? null, label: at?.label ?? null, stageOutcome: at?.outcome ?? null, reason: ses.reason ?? "" });
    }
    runs.push({
      id: l.id,
      sessions: l.sessions.length,
      stages: done.length,
      outcome: l.end?.outcome ?? "unfinished",
      reason: l.end?.reason ?? "",
      usd: l.end?.usd ?? null,
      sessionsWithoutCost: l.end?.sessionsWithoutCost ?? null,
      stagesWithoutCost: l.end?.stagesWithoutCost ?? null,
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
    stagesWithoutCost,
    stages: [...stageTable.values()].map(({ durations, ...t }) => ({ ...t, usd: Number(t.usd.toFixed(4)), usdEst: Number(t.usdEst.toFixed(4)), medianMs: median(durations) })),
    stopped,
    stoppedBy: [...where.entries()].map(([what, n]) => ({ what, n })).sort((a, b) => b.n - a.n),
    lenses: [...lenses.values()].sort((a, b) => b.blocking - a.blocking),
  };
}

// ---------- the summary that is safe to share ----------
// Why a session stopped, from its free-text reason. The first match wins, so the specific codes come first.
const CAUSES = [
  ["dry-run", /^dry run/i],
  ["no-eligible-row", /\b(not|no) eligible\b/i],
  ["done", /^(reached maxTasks|engine row )/],
  ["usage-limit", /usage (pressure|gate|limit)|rate limit|hit your \w+ limit|^budget:/i],
  ["cap", /--max-(cost|minutes)/],
  ["interrupted", /driver exited/i],
  ["owner-decision", /missing owner decision|owner (must )?decides?\b/i],
  ["verify-failed", /verify failed/i],
  ["refute-unresolved", /refute still failing/i],
  ["test-environment", /\bno \w+ server\b|shared [\w ]*database|ECONNREFUSED|docker daemon|tests? could not run/i],
  ["tests-failed", /tests? failed|failing tests?|\b\d+ (failures|failed)\b/i],
  ["dirty-tree", /dirty tree|uncommitted/i],
  ["spec-stopped", /^spec stopped/i],
  ["build-blocked", /^build blocked/i],
  ["no-result", /returned nothing|no JSON result|no stoppedBecause|claude exited/i],
];
const CAUSE_OF_OUTCOME = { limit: "usage-limit", "cap:max-cost": "cap", "cap:max-minutes": "cap", interrupted: "interrupted" };
/** The cause code of a stop: a word from the fixed list above, or "other". Never text from the ledger. */
export const causeOf = (reason, outcome = "") =>
  (Object.hasOwn(CAUSE_OF_OUTCOME, outcome) && CAUSE_OF_OUTCOME[outcome]) || CAUSES.find(([, re]) => re.test(String(reason ?? "")))?.[0] || "other";
/** Stops that are the loop working as designed, or that only the owner or the clock can clear. */
export const ROUTINE_CAUSES = new Set(["dry-run", "no-eligible-row", "done", "usage-limit", "cap", "interrupted", "owner-decision"]);

const SAFE_STAGES = new Set(["plan", "scout", "spec", "research", "build", "measure", "refute", "arbiter", "fix", "review", "verify", "close"]);
const SAFE_OUTCOMES = new Set(["ok", "stopped", "cap:max-cost", "cap:max-minutes", "limit", "failed", "interrupted"]);
const known = (set, v) => (set.has(v) ? v : "other");
/** The day of a ledger time as YYYY-MM-DD, or null. */
export const dayOf = (at) => {
  const ms = typeof at === "string" ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? iso(ms).slice(0, 10) : null;
};

/** The figures that may leave this PC. Every string is a word from a fixed list here or a date; the rest is numbers. */
export function safeSummary(ledgers) {
  const sum = summarize(ledgers);
  const stages = new Map();
  for (const t of sum.stages) {
    const stage = known(SAFE_STAGES, t.stage);
    const x = stages.get(stage) ?? { stage, n: 0, ...Object.fromEntries(STAGE_OUTCOMES.map((o) => [o, 0])), usd: 0, usdEst: 0 };
    for (const k of ["n", ...STAGE_OUTCOMES, "usd", "usdEst"]) x[k] = Number((x[k] + t[k]).toFixed(4));
    stages.set(stage, x);
  }
  const stops = new Map();
  for (const s of sum.stopped) {
    const [cause, stage, outcome] = [causeOf(s.reason, s.outcome), s.stage === null ? null : known(SAFE_STAGES, s.stage), known(SAFE_OUTCOMES, s.outcome)];
    const k = `${cause}/${stage}/${outcome}`;
    const x = stops.get(k) ?? { cause, stage, outcome, sessions: 0, rows: new Set(), days: new Set() };
    x.sessions += 1;
    x.rows.add(s.task ?? `${s.run}/${s.session}`);
    if (dayOf(s.at)) x.days.add(dayOf(s.at));
    stops.set(k, x);
  }
  return {
    v: 1,
    runs: sum.runs.length,
    sessions: sum.sessions,
    usd: sum.usd,
    durationMs: sum.runs.reduce((n, r) => n + (typeof r.durationMs === "number" ? r.durationMs : 0), 0),
    stages: [...stages.values()],
    stops: [...stops.values()].map((x) => ({ ...x, rows: x.rows.size, days: [...x.days].sort() })).sort((a, b) => b.rows - a.rows),
  };
}

const clock = (ms) => {
  if (ms === null || ms === undefined) return "-";
  const sec = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
};
// A ledger named on the command line is somebody's file: every field is printed on one line, control characters out.
function table(head, rows) {
  const all = [head, ...rows].map((r) => r.map((c) => oneLine(c ?? "-") || "-"));
  const width = head.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  // The first column is a name; the rest are figures, set to the right.
  return all.map((r) => "  " + r.map((c, i) => (i === 0 ? c.padEnd(width[i]) : c.padStart(width[i]))).join("  ").trimEnd()).join("\n");
}

export function reportText(sum, where) {
  const out = [];
  const stages = sum.runs.reduce((n, r) => n + r.stages, 0);
  out.push(`ledger report: ${sum.runs.length} run(s), ${sum.sessions} session(s), ${stages} stage(s) in ${where}`);
  // What the total leaves out: whole sessions that reported no cost, and stages that reported none inside a session
  // whose cost is the sum of its stages. "+?" marks a run that is short either way.
  const missing = [sum.sessionsWithoutCost ? `${sum.sessionsWithoutCost} session(s) reported none` : "", sum.stagesWithoutCost ? `${sum.stagesWithoutCost} stage(s) of the sessions counted reported none` : ""].filter(Boolean);
  out.push(`reported cost: $${sum.usd.toFixed(2)} over ${sum.sessions - sum.sessionsWithoutCost} session(s)${missing.length ? `; ${missing.join(", and ")}, so the total misses them` : ""}`);
  out.push("", "Runs");
  out.push(table(["run", "sessions", "stages", "time", "cost", "outcome"], sum.runs.map((r) => [r.id, r.sessions, r.stages, clock(r.durationMs), r.usd === null ? "-" : `$${r.usd.toFixed(2)}${r.sessionsWithoutCost || r.stagesWithoutCost ? "+?" : ""}`, r.outcome])));
  if (sum.stages.length) {
    out.push("", "Stages");
    // The cost column is there once any stage reported one; "+?" marks a stage some of whose runs reported none.
    const isPriced = sum.stages.some((t) => t.priced);
    const cost = (t) => (isPriced ? [t.priced ? `$${t.usd.toFixed(2)}${t.priced < t.n ? "+?" : ""}` : "-"] : []);
    // "cost est": the session's cost split over its stages by tokens, for stages that reported none of their own.
    const isEstimated = sum.stages.some((t) => t.estimated);
    const est = (t) => (isEstimated ? [t.estimated ? `~$${t.usdEst.toFixed(2)}` : "-"] : []);
    out.push(
      table(
        ["stage", "n", ...STAGE_OUTCOMES, "median", "out tok", "in tok", ...(isPriced ? ["cost"] : []), ...(isEstimated ? ["cost est"] : [])],
        sum.stages.map((t) => [t.stage, t.n, ...STAGE_OUTCOMES.map((o) => t[o] || "."), clock(t.medianMs), t.outputTokens, t.inputTokens, ...cost(t), ...est(t)]),
      ),
    );
    if (isEstimated) out.push('  cost est: each session\'s reported cost split over its stages by their share of the tokens; an estimate, not a bill');
  }
  // "stopped" is the loop ending itself, which covers a plain "no eligible task" as well as a blocked build.
  out.push("", `Sessions that did not end "ok": ${sum.stopped.length} of ${sum.sessions}`);
  if (sum.stoppedBy.length) out.push(table(["what", "n"], sum.stoppedBy.map((w) => [w.what, w.n])));
  for (const s of sum.stopped)
    out.push(
      `  ${oneLine(s.run)} session ${oneLine(s.session)}${s.task ? ` task ${oneLine(s.task)}` : ""}: ${oneLine(s.outcome)}${s.label ? ` at ${oneLine(s.label)} (${oneLine(s.stageOutcome)})` : ""}${s.reason ? ` - ${clip(oneLine(s.reason), 120)}` : ""}`,
    );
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
const nanos = (isoTime) => {
  const ms = typeof isoTime === "string" ? Date.parse(isoTime) : NaN;
  return Number.isFinite(ms) ? `${BigInt(ms) * 1000000n}` : null;
};
const attrs = (obj) =>
  Object.entries(obj)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([key, v]) => ({ key, value: typeof v === "boolean" ? { boolValue: v } : typeof v === "number" ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }) : { stringValue: String(v) } }));

/**
 * The ledgers as one ExportTraceServiceRequest: a trace per run, a span per run, session and finished stage. A span
 * needs two times: a row without them is left out and named in `skipped`, and a run without them takes its whole
 * ledger with it, so one bad row never costs the other runs their export.
 */
export function toOtlp(ledgers, skipped = []) {
  const spans = [];
  for (const l of ledgers) {
    if (!l.run) {
      skipped.push(`${l.id}: no run row`);
      continue;
    }
    const traceId = hex(l.id, 32);
    const span = (idText, parent, name, start, end, isError, message, a) => {
      const [from, to] = [nanos(start), nanos(end)];
      if (from === null || to === null) {
        skipped.push(`${l.id} ${idText}: no readable time`);
        return null;
      }
      return {
        traceId,
        spanId: hex(`${l.id}/${idText}`, 16),
        ...(parent ? { parentSpanId: hex(`${l.id}/${parent}`, 16) } : {}),
        name: oneLine(name) || idText,
        kind: SPAN_KIND_INTERNAL,
        startTimeUnixNano: from,
        endTimeUnixNano: to,
        attributes: attrs(a),
        ...(isError ? { status: { code: STATUS_CODE_ERROR, message: oneLine(message) } } : {}),
      };
    };
    const mine = [];
    const sessionSpans = new Set();
    // A run with no run-end row (the driver was killed) ends at its last row.
    const runOutcome = l.end?.outcome ?? "unfinished";
    const runSpan = span("run", null, "build-loop run", l.run.at, l.end?.at ?? l.lastAt, runOutcome !== "done", runOutcome, {
        "buildloop.run": l.id,
        "buildloop.outcome": runOutcome,
        "buildloop.reason": l.end?.reason,
        "buildloop.exit_code": l.end?.exit,
        "buildloop.cost_usd": l.end?.usd,
        "buildloop.sessions_without_cost": l.end?.sessionsWithoutCost,
      "buildloop.branch": l.run.branch,
    });
    if (!runSpan) continue;
    mine.push(runSpan);
    for (const s of l.sessions) {
      // "stopped" is the loop ending itself (no eligible task, a dry run, a blocked build): not an error by itself.
      const sp = span(`session/${s.session}`, "run", `session ${s.session}`, s.startedAt, s.endedAt, !["ok", "stopped"].includes(s.outcome), s.outcome, {
        "buildloop.session": s.session,
        "buildloop.session_id": s.sessionId,
        "buildloop.task": s.task,
        "buildloop.outcome": s.outcome,
        "buildloop.reason": s.reason,
        "buildloop.cost_usd": s.usd,
        "buildloop.turns": s.turns,
      });
      if (!sp) continue;
      mine.push(sp);
      sessionSpans.add(s.session);
    }
    for (const s of l.stages) {
      if (s.open) continue;
      // The session span is the parent when the session has one; a stage of a killed run hangs off the run.
      const parent = sessionSpans.has(s.session) ? `session/${s.session}` : "run";
      mine.push(
        span(`stage/${s.session}/${s.key}`, parent, s.label, s.startedAt, s.endedAt, ["fail", "empty", "died", "cut"].includes(s.outcome), s.outcome, {
          "buildloop.stage": s.stage,
          "buildloop.phase": s.phase,
          "buildloop.outcome": s.outcome,
          "buildloop.model_alias": s.alias,
          "buildloop.effort": s.effort,
          "buildloop.tools": s.tools,
          "buildloop.cost_usd": s.usd,
          "buildloop.cache_read_tokens": s.tokens?.cacheRead,
          "buildloop.cache_write_tokens": s.tokens?.cacheWrite,
          "gen_ai.request.model": s.model,
          "gen_ai.usage.input_tokens": s.tokens?.input,
          "gen_ai.usage.output_tokens": s.tokens?.output,
        }),
      );
    }
    spans.push(...mine.filter(Boolean));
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
  if (isHelp || !["report", "summary", "export"].includes(cmd)) {
    // The comment block under the shebang, up to its first non-comment line.
    const src = readFileSync(new URL(import.meta.url)).toString().split(/\r?\n/);
    console.log(src.slice(1, src.findIndex((l, i) => i > 0 && !l.startsWith("//"))).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
    return isHelp ? 0 : 2;
  }
  // A flag that takes a value never takes the next flag as one ("--out --endpoint x" is a mistake, not a file name).
  const bare = rest.find((a, i) => VALUED.includes(a) && (rest[i + 1] === undefined || rest[i + 1].startsWith("--")));
  if (bare) {
    console.error(`${bare} needs a value`);
    return 2;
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
  if (cmd === "summary") {
    console.log(JSON.stringify(safeSummary(ledgers), null, 2));
    return 0;
  }
  const skipped = [];
  const doc = toOtlp(ledgers, skipped);
  const n = doc.resourceSpans[0].scopeSpans[0].spans.length;
  if (skipped.length) console.error(`left out ${skipped.length} span(s): ${clip(skipped.map(oneLine).join("; "), 400)}`);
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
      // A redirect is refused, not followed: the headers may carry a token meant for this host alone.
      res = await fetch(url, { method: "POST", headers, body, redirect: "error" });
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

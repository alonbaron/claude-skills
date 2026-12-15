#!/usr/bin/env node
// The flow picker: every TODO_WORKFLOW.md row runs on one of two flows, and carries its flow as a marker in the row.
//   light  one build session per row (the build loop's mechanical profile; a docs or fix row keeps its own light
//          profile), the affected tests only, CI as the gate, one batch review at the end of the batch
//   loop   the full pipeline (the engine profile)
//
//   node <plugin-root>/scripts/flow.mjs label [--phase X | --rows A,B] [--write]
//                             pick a flow for each open row that has no marker and print "id, flow, reason, source"
//                             (source: "auto" = the rules, "label" = a marker already in the row, left as it is).
//                             A dry run by default; --write adds the markers to the file and changes nothing else.
//                             --phase X: the rows under a heading "Phase X ..." or "X ...", or whose id starts "X-"/"X.".
//                             --rows: those ids, whatever their status. Neither: every row not finished or merged.
//   node <plugin-root>/scripts/flow.mjs escalate <id> --reason "<text>" [--base <commit>]
//                             move the row to the loop flow: its marker becomes "(flow: loop - escalated: <text>)".
//                             A row that is "[FINISHED - PENDING MERGE]" is reopened so the next build-loop run
//                             rebuilds it on engine: its Status token becomes "[IN PROGRESS]" (the note stays) and
//                             .build-loop/<id>.json is written with "escalated". The base commit is --base, else the
//                             parent of the row's "Build-Loop-Stage: <id> plan" commit, else the merge base with main;
//                             with no branch or no base the Status cell becomes "[ ]" and no state is written.
//   node <plugin-root>/scripts/flow.mjs ci-fail <id>
//                             record one red CI run of a light row. The first adds "; ci-fail 1" to the row's marker;
//                             the second escalates the row with the reason "CI failed twice".
//   --todo <file>  the tracker (default: <repo>/TODO_WORKFLOW.md)        --repo <path>  the repo (default: cwd)
//
// The marker sits at the end of the row's Task cell, so the table stays a five-cell table:
//   | NTF-03 | End-to-end spec: ... (flow: light - test-only: "End-to-end spec" follows the existing test patterns) | ... |
// Syntax: "(flow: " + light|loop + an optional " - <one-line reason>" + ")"; the reason holds no "(", ")" or "|".
// Edit the word to flip a row. The build loop reads the marker under its default profile "auto", and a marker that
// is there always beats the rules and the usage-pressure rule (docs/task-profiles.md, "Flow picker").
//
// The rules live once, in workflows/build-loop.js between its ">>> flow rules" and "<<< flow rules" lines. That file
// is a Workflow script and can neither import nor export, so this module evaluates the block and exports what it
// defines: classifyRow, parseFlowLabel, pickFlow, flowProfile and the keyword tables.
// escalate and ci-fail edit TODO_WORKFLOW.md (and .build-loop/) in the working tree and commit nothing: the caller
// commits both on the row's branch. Exit codes: 0 done, 2 bad arguments or no such row.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// ---------- the rules, shared with the build loop ----------
const RULE_NAMES = ["RISK", "MIGRATION", "MIGRATION_DDL", "DATA_ONLY", "DOCS", "CODE", "FIX", "MECHANICAL", "FLOW_LABEL", "LOOP_RULE", "LIGHT_RULE", "QUALITY_TAG", "DATA_RISK", "LARGE", "VAGUE", "DONE_TEST", "TEST_ONLY", "taskCell", "classifyRow", "parseFlowLabel", "stripFlowLabel", "pickFlow", "flowProfile"];
function loadRules() {
  const file = fileURLToPath(new URL("../workflows/build-loop.js", import.meta.url));
  const m = /\/\/ >>> flow rules[^\n]*\n([\s\S]*?)\n\/\/ <<< flow rules/.exec(readFileSync(file, "utf8"));
  if (!m) throw new Error(`flow.mjs: no ">>> flow rules" block in ${file}`);
  return new Function(`${m[1]}\nreturn { ${RULE_NAMES.join(", ")} };`)();
}
const rules = loadRules();
export const { RISK, FLOW_LABEL, LOOP_RULE, taskCell, classifyRow, parseFlowLabel, stripFlowLabel, pickFlow, flowProfile } = rules;

// ---------- table rows ----------
export const STATUS = { todo: "[ ]", inProgress: "[IN PROGRESS]", finished: "[FINISHED - PENDING MERGE]", done: "[MERGED/DONE]", blocked: "[BLOCKED]" };
export const CI_FAILS_TO_ESCALATE = 2;
const STATE_DIR = ".build-loop";

// A table line as {id, task, ref, status, branch, at}; null for prose, the header and the separator. `at` holds the
// offsets of the unescaped "|" ("\|" stays inside its cell), so an edit touches one cell and nothing else.
export function parseRow(line) {
  if (!/^\s*\|/.test(line)) return null;
  const at = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === "|") at.push(i);
  }
  if (at.length < 6) return null; // # | Task | Architecture Ref | Status | Branch
  const cell = (n) => line.slice(at[n] + 1, at[n + 1]);
  const id = cell(0).trim();
  if (!id || id === "#" || /^:?-+:?$/.test(id)) return null;
  return { id, task: cell(1), ref: cell(2), status: cell(3), branch: cell(4), at };
}
const setCell = (line, row, n, text) => line.slice(0, row.at[n] + 1) + text + line.slice(row.at[n + 1]);
const splitLines = (text) => ({ lines: String(text).split(/\r?\n/), eol: /\r\n/.test(text) ? "\r\n" : "\n" });

// Every task row of the tracker, with its line number and the heading it sits under.
export function tableRows(todoText) {
  const out = [];
  let phase = "";
  splitLines(todoText).lines.forEach((line, index) => {
    const h = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) phase = h[1];
    const row = parseRow(line);
    if (row) out.push({ ...row, line, index, phase });
  });
  return out;
}
export const findRow = (todoText, id) => tableRows(todoText).find((r) => r.id === id) || null;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function inPhase(row, phase) {
  const x = escapeRe(String(phase).trim());
  const heading = row.phase.replace(/^phase\s+/i, "");
  return new RegExp(`^${x}(?![\\w])`, "i").test(heading) || new RegExp(`^${x}[-.]`, "i").test(row.id);
}
// A row of the tracker (its Status cell starts with a status string) that is not finished or merged.
const isOpen = (row) => /^\s*\[/.test(row.status) && !/^\s*\[(FINISHED - PENDING MERGE|MERGED\/DONE)\]/i.test(row.status);

// ---------- the marker ----------
export function formatLabel(flow, reason = "", ciFails = 0) {
  const text = [String(reason || "").replace(/[()]/g, "").replace(/\|/g, "/").replace(/\s+/g, " ").trim(), ciFails ? `ci-fail ${ciFails}` : ""].filter(Boolean).join("; ");
  return `(flow: ${flow}${text ? ` - ${text}` : ""})`;
}
// The line with its marker set: a marker already in the row is replaced where it stands, a new one goes to the end
// of the Task cell. Nothing else on the line changes.
export function setRowLabel(line, flow, reason = "", ciFails = 0) {
  const label = formatLabel(flow, reason, ciFails);
  if (FLOW_LABEL.test(line)) return line.replace(FLOW_LABEL, () => label);
  const row = parseRow(line);
  if (!row) return line;
  const body = row.task.replace(/\s+$/, "");
  return setCell(line, row, 1, `${body} ${label}${row.task.slice(body.length) || " "}`);
}

// ---------- label ----------
// {text, results, unknown}: results = [{id, flow, reason, source}] for the chosen rows; text = the tracker with a
// marker added to each chosen row that had none; unknown = the --rows ids the tracker does not hold.
export function labelRows(todoText, { phase = null, rows = null } = {}) {
  const { lines, eol } = splitLines(todoText);
  const all = tableRows(todoText);
  const chosen = rows ? all.filter((r) => rows.includes(r.id)) : all.filter((r) => isOpen(r) && (!phase || inPhase(r, phase)));
  const results = chosen.map((r) => {
    const label = parseFlowLabel(r.line);
    if (label) return { id: r.id, flow: label.flow, reason: label.reason, source: "label" };
    const auto = pickFlow(r.line);
    lines[r.index] = setRowLabel(r.line, auto.flow, auto.reason);
    return { id: r.id, flow: auto.flow, reason: auto.reason, source: "auto" };
  });
  return { text: lines.join(eol), results, unknown: rows ? rows.filter((id) => !all.some((r) => r.id === id)) : [] };
}

// ---------- escalate ----------
// The tracker with row `id` moved to the loop flow. reopenAs: the token a "[FINISHED - PENDING MERGE]" Status gets
// ("[IN PROGRESS]" keeps the note behind it; "[ ]" replaces the cell), or null to leave the Status alone.
// Returns null when there is no such row.
export function escalateRow(todoText, id, reason, reopenAs = null) {
  const { lines, eol } = splitLines(todoText);
  const row = findRow(todoText, id);
  if (!row) return null;
  const why = `escalated: ${String(reason || "").replace(/^escalated:\s*/i, "").trim() || "no reason given"}`;
  let line = row.line;
  const isReopened = Boolean(reopenAs) && row.status.trimStart().startsWith(STATUS.finished);
  if (isReopened) line = setCell(line, row, 3, reopenAs === STATUS.todo ? ` ${STATUS.todo} ` : row.status.replace(STATUS.finished, reopenAs));
  lines[row.index] = setRowLabel(line, "loop", why);
  return { text: lines.join(eol), reason: why, isReopened };
}

// The commit a reopened row's engine run diffs against: the parent of its plan commit, else the merge base with main.
function findBase(repo, id, branch) {
  const git = (...a) => {
    const r = spawnSync("git", a, { cwd: repo, encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : "";
  };
  const tip = branch && git("rev-parse", "--verify", "--quiet", `${branch}^{commit}`) ? branch : "HEAD";
  const plans = git("log", "--format=%H", "--fixed-strings", `--grep=Build-Loop-Stage: ${id} plan`, tip).split(/\s+/).filter(Boolean);
  if (plans.length) return git("rev-parse", `${plans[plans.length - 1]}^`);
  const head = git("rev-parse", tip);
  for (const main of ["origin/HEAD", "origin/main", "main", "origin/master", "master"]) {
    const base = git("merge-base", tip, main);
    if (base && base !== head) return base;
  }
  return "";
}

// escalate on disk. Returns {reason, status, state, branch} or null when the row is missing.
export function escalateOnDisk({ repo, todo, id, reason, base = "" }) {
  const text = readFileSync(todo, "utf8");
  const row = findRow(text, id);
  if (!row) return null;
  const branch = row.branch.replace(/`/g, "").trim().replace(/^[—–-]+$/, "");
  let reopenAs = null;
  let state = null;
  if (row.status.trimStart().startsWith(STATUS.finished)) {
    const baseCommit = /^[\w.-]+$/.test(id) && branch ? base || findBase(repo, id, branch) : "";
    reopenAs = baseCommit ? STATUS.inProgress : STATUS.todo;
    if (baseCommit) state = { taskId: id, profile: "engine", baseCommit, branch, completedStages: ["plan"], artifacts: {}, escalated: String(reason).replace(/^escalated:\s*/i, "").trim() };
  }
  const out = escalateRow(text, id, reason, reopenAs);
  writeFileSync(todo, out.text, "utf8");
  let statePath = null;
  if (state) {
    mkdirSync(join(repo, STATE_DIR), { recursive: true });
    statePath = `${STATE_DIR}/${id}.json`;
    writeFileSync(join(repo, statePath), JSON.stringify(state, null, 2) + "\n", "utf8");
  }
  return { reason: out.reason, status: out.isReopened ? reopenAs : null, state: statePath, branch };
}

// ---------- ci-fail ----------
// One more red CI run for row `id`: {count, shouldEscalate, text} (text = the tracker with the count in the row's
// marker; unchanged when the row escalates, which is the caller's next step), {loop: true} for a row that is on the
// loop flow already, or null when there is no such row.
export function ciFailRow(todoText, id) {
  const { lines, eol } = splitLines(todoText);
  const row = findRow(todoText, id);
  if (!row) return null;
  const label = parseFlowLabel(row.line) || { ...pickFlow(row.line), ciFails: 0 };
  if (label.flow === "loop") return { loop: true, count: label.ciFails, shouldEscalate: false, text: todoText };
  const count = label.ciFails + 1;
  if (count >= CI_FAILS_TO_ESCALATE) return { count, shouldEscalate: true, text: todoText };
  lines[row.index] = setRowLabel(row.line, "light", label.reason, count);
  return { count, shouldEscalate: false, text: lines.join(eol) };
}

// ---------- CLI ----------
function main(argv) {
  const flag = (name) => argv.includes(name);
  const val = (name, dflt = "") => {
    const i = argv.indexOf(name);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : dflt;
  };
  const fail = (text) => {
    process.stderr.write(`flow: ${text}\n`);
    return 2;
  };
  const cmd = argv[0];
  if (!cmd || flag("--help") || flag("-h")) {
    const src = readFileSync(new URL(import.meta.url), "utf8").split(/\r?\n/).slice(1);
    process.stdout.write(src.slice(0, src.findIndex((l) => !l.startsWith("//"))).map((l) => l.replace(/^\/\/ ?/, "")).join("\n") + "\n");
    return cmd ? 0 : 2;
  }
  const repo = resolve(val("--repo", process.cwd()));
  const todo = resolve(val("--todo", join(repo, "TODO_WORKFLOW.md")));
  if (!existsSync(todo)) return fail(`no tracker at ${todo}`);
  const id = argv[1] && !argv[1].startsWith("--") ? argv[1] : "";

  if (cmd === "label") {
    if (flag("--phase") && flag("--rows")) return fail("give --phase or --rows, not both");
    const rows = flag("--rows") ? val("--rows").split(",").map((s) => s.trim()).filter(Boolean) : null;
    const phase = flag("--phase") ? val("--phase") : null;
    if ((flag("--rows") && !rows.length) || (flag("--phase") && !phase)) return fail("--phase and --rows need a value");
    const out = labelRows(readFileSync(todo, "utf8"), { phase, rows });
    if (out.unknown.length) return fail(`no such row: ${out.unknown.join(", ")}`);
    for (const r of out.results) process.stdout.write(`${r.id}\t${r.flow}\t${r.reason || "(no reason)"}\t${r.source}\n`);
    const fresh = out.results.filter((r) => r.source === "auto").length;
    if (flag("--write") && fresh) writeFileSync(todo, out.text, "utf8");
    process.stderr.write(`flow: ${out.results.length} row(s), ${fresh} without a marker${flag("--write") ? (fresh ? `; wrote ${fresh} marker(s) to ${todo}` : "; nothing to write") : fresh ? "; dry run, add --write to put the markers in the rows" : ""}\n`);
    return 0;
  }
  if (cmd === "escalate" || cmd === "ci-fail") {
    if (!id) return fail(`${cmd} needs a row id`);
    let reason = val("--reason");
    if (cmd === "ci-fail") {
      const f = ciFailRow(readFileSync(todo, "utf8"), id);
      if (!f) return fail(`no such row: ${id}`);
      if (f.loop) {
        process.stdout.write(`${id}: already on the loop flow; nothing to escalate\n`);
        return 0;
      }
      if (!f.shouldEscalate) {
        writeFileSync(todo, f.text, "utf8");
        process.stdout.write(`${id}: CI failure ${f.count} of ${CI_FAILS_TO_ESCALATE} recorded in the row's marker; still light. Commit ${todo}\n`);
        return 0;
      }
      reason = "CI failed twice";
    } else if (!reason) return fail('escalate needs --reason "<text>"');
    const e = escalateOnDisk({ repo, todo, id, reason, base: val("--base") });
    if (!e) return fail(`no such row: ${id}`);
    const reopened = e.status === STATUS.inProgress ? `; Status set to ${e.status}, ${e.state} written: the next build-loop run resumes it on engine` : e.status ? `; Status set to ${e.status} (no branch or base commit found, so no state file): the next build-loop run starts it again on engine` : "";
    process.stdout.write(`${id}: flow loop (${e.reason})${reopened}. Commit ${todo}${e.state ? ` and ${STATE_DIR}/` : ""} on the row's branch\n`);
    return 0;
  }
  return fail(`unknown command "${cmd}" (label, escalate, ci-fail)`);
}

const self = fileURLToPath(import.meta.url);
const same = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
if (process.argv[1] && same(resolve(process.argv[1]), self)) process.exitCode = main(process.argv.slice(2));

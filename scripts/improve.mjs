#!/usr/bin/env node
// The improve launcher: finds a problem that repeated, has one capped session reproduce and fix it, proves the fix on
// both commits, and opens a PR. It never merges. Design: docs/improve-design.md. Limits: scripts/improve-limits.mjs.
//
//   node <plugin-root>/scripts/improve.mjs collect               the repeated problems as JSON; no model, no session
//   node <plugin-root>/scripts/improve.mjs run --max-cost <usd> --eval-max-cost <usd>
//                                                                one run; both caps are required
//   --repo <path>        the repo to improve (default: cwd)
//   --from <path>        a repo the build loop ran in; repeat it for more (default: the repo to improve)
//   --days <n>           how far back to look (default 60)
//   --no-transcripts     leave the local session transcripts out
//   --no-pr              run: stop with the finished branch and the PR text on disk
//   --max-minutes <n>    run: the session's wall clock (default 45)
//   --model <name>       run: the session's model (default opus)
//   --eval-model <name>  run: the model the eval cases run on (default claude-fable-5-2)
//   --plugin-dir <path>  run: the plugin the session loads (default: this checkout)
//
// Exit codes: 0 a PR, a reported patch, or nothing to do; 1 the run failed or broke a limit (nothing is published);
// 2 bad arguments.
//
// A problem counts when it was seen in two different tasks or sessions. Retries of one row are one sighting, and so
// is one incident found in both the ledger and the handoff. A PR from an earlier run settles its problem: an open one
// skips it, a closed or merged one leaves only the sightings after it.
//
// The session works in a clone with no remote, with no GitHub login in its environment, under the guard's improve
// stage. What it committed is copied to a second clone before anything here trusts it. Login files under the home
// directory are still readable by a process that sets out to read them; the guard and the diff check are what stop a
// push. Transcripts are read on this PC only: the candidates name a file and line, and nothing is published that
// shares six words in a row with a private source.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ROUTINE_CAUSES, causeOf, dayOf, ledgerFiles, readLedger, runsDir, summarize } from "./ledger.mjs";
import { REJECTED, checkFiles, isTestPath } from "./improve-limits.mjs";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RUNS = 3; // of a new test, and of each eval case, on each commit
const PASS = 0.7; // the suite's threshold
const oneLine = (v) => String(v ?? "").replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
const clip = (t, n) => (t.length <= n ? t : `${t.slice(0, n - 1)}…`);

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, ...opts });
  return { ok: r.status === 0, code: r.status, out: r.stdout ?? "", err: r.stderr || r.error?.message || "", timedOut: r.error?.code === "ETIMEDOUT" };
}
function must(cmd, args, opts) {
  const r = run(cmd, args, opts);
  if (!r.ok) throw new Error(`${cmd} ${args.slice(0, 4).join(" ")}: ${clip(oneLine(r.err || r.out), 300)}`);
  return r.out.trim();
}

// ---------- collect ----------
const ledgerSightings = (repo) =>
  summarize(ledgerFiles(runsDir(repo)).map(readLedger)).stopped.map((s) => ({
    problem: `loop:${causeOf(s.reason, s.outcome)}`,
    key: s.task ? `${repo}#${s.task}` : `${s.run}/${s.session}`,
    at: s.at,
    source: "ledger",
    quote: s.reason,
  }));

function handoffSightings(repo) {
  const file = join(repo, "docs", "handoff.md");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split(/^## /m).slice(1).flatMap((entry) => {
    const [head, ...body] = entry.split("\n");
    const m = head.match(/^(\d{4}-\d{2}-\d{2})\s+\S+\s+(\S+) \[BLOCKED\]/);
    if (!m) return [];
    const why = body.find((l) => /^- (Blocked|Failed)/i.test(l)) ?? body.join(" ");
    return [{ problem: `loop:${causeOf(why)}`, key: `${repo}#${m[2]}`, at: m[1], source: "handoff", quote: why.replace(/^- /, "") }];
  });
}

/** Cases under the threshold in the summaries CI keeps on eval-results. A case whose newest run passes is settled. */
function evalSightings(repo) {
  const ref = "refs/remotes/origin/eval-results";
  const names = run("git", ["-C", repo, "ls-tree", "--name-only", ref, "results/"]);
  const skillOf = new Map();
  const evals = join(repo, "evals");
  for (const skill of existsSync(evals) ? readdirSync(evals) : [])
    if (statSync(join(evals, skill)).isDirectory()) for (const c of readdirSync(join(evals, skill))) skillOf.set(c, skill);
  const byCase = new Map();
  for (const name of names.out.split("\n").filter((n) => n.endsWith(".txt")).slice(-60)) {
    const text = run("git", ["-C", repo, "show", `${ref}:${name}`]).out;
    if (/^listing budget: default/m.test(text)) continue; // an experiment that hides skills on purpose
    const at = text.match(/^started: (\S+)/m)?.[1];
    const commit = text.match(/ commit: (\S+)/)?.[1];
    for (const [, c, score, flag] of text.matchAll(/^== (\S+)  with (\d\.\d\d)  without \S+(.*)$/gm))
      if (skillOf.has(c) && !flag.includes("INVALID")) byCase.set(c, [...(byCase.get(c) ?? []), { at, commit, score: Number(score) }]);
  }
  return [...byCase].flatMap(([c, rows]) => {
    rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    if (rows.at(-1).score >= PASS) return [];
    return rows.filter((r) => r.score < PASS).map((r) => ({ problem: `eval:${skillOf.get(c)}/${c}`, key: r.commit, at: r.at, source: "eval-results", quote: `scored ${r.score}` }));
  });
}

function ciSightings(repo, gh) {
  // `evals` is left out: a missed score and a usage limit are both "failure" there, and evalSightings reads its summary.
  const rows = gh(["run", "list", "--branch", "main", "--status", "failure", "--limit", "50", "--json", "workflowName,headSha,createdAt"]);
  return (rows ?? []).filter((r) => r.workflowName !== "evals").map((r) => ({ problem: `ci:${r.workflowName}`, key: r.headSha, at: r.createdAt, source: "ci", quote: `run failed at ${String(r.headSha).slice(0, 7)}` }));
}

function misfireSightings(repo, gh, owner) {
  const field = (body, name) => oneLine(body.match(new RegExp(`### ${name}\\s+([^\\n]+)`))?.[1]);
  const rows = gh(["issue", "list", "--state", "open", "--author", owner, "--search", "[misfire] in:title", "--limit", "50", "--json", "number,createdAt,body"]);
  return (rows ?? []).map((r) => ({
    problem: `misfire:${field(String(r.body), "Skill").split(" ")[0] || "unknown"}:${/^Didn't/.test(field(String(r.body), "What went wrong")) ? "quiet" : "fired"}`,
    key: `#${r.number}`,
    at: r.createdAt,
    source: `issue #${r.number}`,
    quote: field(String(r.body), "Actual"),
  }));
}

const CORRECTION = /^(no\b|nope|stop\b|wrong)|\b(i (already )?(said|told you)|don't|do not|never|again|instead of|not what i)\b/i;
const words = (t) => t.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
/** The short messages a person typed into sessions of this repo: {file, line, at, text}. Local only. */
function typedMessages(repo, home, since) {
  const dir = join(home, ".claude", "projects", resolve(repo).replace(/[^A-Za-z0-9]/g, "-"));
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".jsonl") && statSync(join(dir, f)).mtimeMs >= since).flatMap((f) =>
    readFileSync(join(dir, f), "utf8").split("\n").flatMap((line, i) => {
      if (!line.includes('"type":"user"')) return [];
      try {
        const e = JSON.parse(line);
        const c = e.message?.content;
        const text = oneLine(typeof c === "string" ? c : (c ?? []).filter((b) => b.type === "text").map((b) => b.text).join(" "));
        return e.isMeta || e.isSidechain || !text || text.length > 600 || text.startsWith("<") ? [] : [{ file: join(dir, f), line: i + 1, at: e.timestamp, text }];
      } catch {
        return [];
      }
    }),
  );
}
/** Corrections that say nearly the same thing in different sessions. No text leaves this function, only where it is. */
function correctionSightings(messages) {
  const groups = [];
  for (const m of messages.filter((x) => CORRECTION.test(x.text))) {
    const set = new Set(words(m.text).filter((w) => w.length > 3));
    if (set.size < 3) continue;
    const near = groups.find((g) => {
      const both = [...set].filter((w) => g.set.has(w)).length;
      return both / (set.size + g.set.size - both) >= 0.6;
    });
    if (near) near.rows.push(m);
    else groups.push({ set, rows: [m] });
  }
  return groups.flatMap((g) => {
    const id = createHash("sha256").update([...g.set].sort().join(" ")).digest("hex").slice(0, 8);
    return g.rows.map((m) => ({ problem: `correction:${id}`, key: m.file, at: m.at, source: "transcript", ref: `${m.file}:${m.line}` }));
  });
}

/** Sightings grouped by problem. Two different keys make a repeat; routine and unclassified stops never do. */
export function repeated(sightings, settled = new Map(), since = 0) {
  const byProblem = new Map();
  for (const s of sightings) {
    const day = dayOf(s.at);
    const [kind, code] = s.problem.split(/:(.*)/s);
    if (!day || Date.parse(s.at) < since || (kind === "loop" && (ROUTINE_CAUSES.has(code) || code === "other"))) continue;
    if (day <= (settled.get(s.problem) ?? "")) continue;
    const { key, at, problem, quote, ...rest } = s;
    const seen = byProblem.get(problem) ?? new Map();
    // The same task or session again: a retry, or the same incident in a second source.
    if (!seen.has(key)) seen.set(key, { date: day, ...rest, ...(quote ? { quote: clip(oneLine(quote), 300) } : {}) });
    byProblem.set(problem, seen);
  }
  const all = [...byProblem].map(([problem, seen]) => ({ problem, seen: [...seen.values()].sort((a, b) => a.date.localeCompare(b.date)) }));
  return { candidates: all.filter((c) => c.seen.length > 1).sort((a, b) => b.seen.length - a.seen.length), seenOnce: all.filter((c) => c.seen.length === 1).length };
}

/** The day each problem was settled by an earlier improve PR; an open PR settles it for good. */
function settledBy(prs) {
  const out = new Map();
  for (const p of prs ?? []) {
    const problem = String(p.body).match(/^Problem: `([^`]+)`/m)?.[1];
    if (!problem || !String(p.headRefName).startsWith("improve/")) continue;
    const day = p.state === "OPEN" ? "9999" : dayOf(p.closedAt) ?? "";
    if (day > (out.get(problem) ?? "")) out.set(problem, day);
  }
  return out;
}

export function collect(o) {
  const notes = [];
  const since = Date.now() - o.days * 86400000;
  const gh = (args) => {
    const r = run("gh", args, { cwd: o.repo });
    try {
      if (r.ok) return JSON.parse(r.out);
    } catch {}
    notes.push(`gh ${args[0]} ${args[1]} not read: ${clip(oneLine(r.err), 120)}`);
    return null;
  };
  const slug = gh(["repo", "view", "--json", "nameWithOwner"])?.nameWithOwner ?? null;
  const prs = slug ? gh(["pr", "list", "--state", "all", "--limit", "300", "--json", "headRefName,state,closedAt,body"]) : [];
  const messages = o.transcripts ? [...new Set([o.repo, ...o.from])].flatMap((r) => typedMessages(r, o.home, since)) : [];
  const sightings = [
    ...o.from.flatMap((r) => [...ledgerSightings(r), ...handoffSightings(r)]),
    ...evalSightings(o.repo),
    ...(slug ? [...ciSightings(o.repo, gh), ...misfireSightings(o.repo, gh, slug.split("/")[0])] : []),
    ...correctionSightings(messages),
  ];
  const found = repeated(sightings, settledBy(prs), since);
  const isPrivate = (s) => s.source === "ledger" || s.source === "transcript" || s.source === "handoff";
  // For the launcher alone: what must not appear in anything it publishes.
  const secrets = { texts: [...sightings.filter(isPrivate).map((s) => s.quote ?? ""), ...messages.map((m) => m.text)], names: o.from.filter((r) => r !== o.repo).map((r) => basename(r)) };
  return { doc: { v: 1, ...found, notes }, secrets, slug, prsRead: prs !== null };
}

// ---------- what may be published ----------
const SHINGLE = 6;
/**
 * Why a text may not be published, or null: an email address, a private repo's name, or six words in a row from a
 * private source. `known` is text the repo already holds, which is no secret.
 */
export function leak(text, { texts, names }, known = "") {
  if (/[\w.+-]+@(?!example\.)[\w-]+\.(?!invalid\b|test\b|example\b)[a-z]{2,}/i.test(text)) return "an email address";
  const name = names.find((n) => text.toLowerCase().includes(n.toLowerCase()));
  if (name) return "the name of another repo";
  const grams = (t) => {
    const w = words(t);
    return w.slice(SHINGLE - 1).map((_, i) => w.slice(i, i + SHINGLE).join(" "));
  };
  const mine = new Set(grams(text));
  for (const g of grams(known)) mine.delete(g);
  return texts.some((t) => grams(t).some((g) => mine.has(g))) ? "words copied from a ledger, a handoff or a transcript" : null;
}

// ---------- the session ----------
/** The environment of the session and of every test: no GitHub login, no git config but a name to commit with. */
function bareEnv(dir, who) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GH|GITHUB|GIT|SSH)_/.test(k)) delete env[k];
  delete env.NODE_TEST_CONTEXT; // set inside "node --test"; a nested run would then skip its tests and exit 0
  const config = join(dir, "gitconfig");
  writeFileSync(config, `[user]\n\tname = ${who.name}\n\temail = ${who.email}\n`);
  mkdirSync(join(dir, "no-gh"), { recursive: true });
  return { ...env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "false", GH_CONFIG_DIR: join(dir, "no-gh") };
}

function session(o, work, candidates, env) {
  const settings = JSON.stringify({ attribution: { commit: "", pr: "", sessionUrl: false } });
  const settingsFile = join(dirname(work), "settings.json");
  writeFileSync(settingsFile, settings);
  const args = ["-p", "--model", o.model, "--permission-mode", "auto", "--allowedTools", "Skill", "--disallowedTools", "Agent,Workflow,WebFetch,WebSearch",
    "--output-format", "json", "--max-budget-usd", String(o.maxCost), "--settings", settingsFile, "--setting-sources", "project,local", "--strict-mcp-config", "--plugin-dir", o.pluginDir];
  const isWin = process.platform === "win32"; // claude is a .cmd shim there, which needs a shell and quotes
  const r = run("claude", isWin ? args.map((a) => (/[\s\\]/.test(a) ? JSON.stringify(a) : a)) : args, {
    cwd: work,
    env: { ...env, ALON_SKILLS_GUARD: "1", ALON_SKILLS_STAGE: "improve" },
    shell: isWin,
    timeout: o.maxMinutes * 60000,
    input: `Use the alon-skills:improve skill with args: run ${candidates}\nReply with only the JSON object it asks for.`,
  });
  const json = (t) => {
    try {
      return JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1));
    } catch {
      return null;
    }
  };
  const doc = json(r.out);
  const usd = Number(doc?.total_cost_usd ?? 0);
  if (r.timedOut) throw new Error(`the session passed --max-minutes ${o.maxMinutes}`);
  if (doc?.subtype === "error_max_budget_usd") throw new Error(`the session reached --max-cost $${o.maxCost}`);
  if (!r.ok || !doc) throw new Error(`claude exited ${r.code}: ${clip(oneLine(doc?.result ?? (r.err || r.out)), 300)}`);
  return { usd, result: json(String(doc.result ?? "")), text: String(doc.result ?? "") };
}

// ---------- the diff ----------
const git = (dir, env, ...args) => must("git", ["-C", dir, ...args], { env });
function changed(dir, env, from, to) {
  const status = { A: "added", M: "modified", D: "removed", T: "changed" };
  return git(dir, env, "diff", "--name-status", "--no-renames", from, to).split("\n").filter(Boolean).map((l) => {
    const [s, filename] = l.split("\t");
    return { filename, status: status[s] ?? "changed", patch: filename === REJECTED ? git(dir, env, "diff", from, to, "--", filename) : "" };
  });
}

/** Every way the two commits of a fix break the rules of a run. */
export function diffProblems(dir, env, base, who) {
  const commits = git(dir, env, "rev-list", "--reverse", `${base}..HEAD`).split("\n").filter(Boolean);
  if (commits.length !== 2) return [`a fix is two commits (the reproduction, then the change), found ${commits.length}`];
  const existsAt = (rev) => (p) => run("git", ["-C", dir, "rev-parse", "--verify", "--quiet", `${rev}:${p}`], { env }).ok;
  const [repro, fix] = [changed(dir, env, base, commits[0]), changed(dir, env, commits[0], commits[1])];
  const out = [...checkFiles(repro, existsAt(base)), ...checkFiles(fix, existsAt(commits[0]))];
  if (!repro.length || repro.some((f) => f.status !== "added" || !isTestPath(f.filename))) out.push("commit 1 may only add a new eval case or test");
  if (!fix.length) out.push("commit 2 changes nothing");
  for (const f of fix) if (isTestPath(f.filename)) out.push(`commit 2 touches ${f.filename}: the reproduction is frozen once it is committed`);
  for (const l of git(dir, env, "log", "--format=%an <%ae>|%cn <%ce>", `${base}..HEAD`).split("\n"))
    if (l !== `${who.name} <${who.email}>|${who.name} <${who.email}>`) out.push("a commit is not by the repo owner");
  if (/co-authored-by|generated with|🤖/i.test(git(dir, env, "log", "--format=%B", `${base}..HEAD`))) out.push("a commit message carries an attribution line");
  return out;
}

// ---------- proof ----------
const testCommands = (dir, env, ...args) => {
  const r = run(process.execPath, [join(pluginRoot, "scripts", "affected-tests.mjs"), "--repo", dir, "--json", ...args], { env });
  return JSON.parse(r.out).commands;
};
const passes = (dir, env, command) => run(command, [], { cwd: dir, env, shell: true, timeout: 600000 }).ok;

/** New tests on both commits, then the tests the whole change affects. Returns {rows, rejected}. */
function proveTests(dir, env, base, repro, head, files) {
  git(dir, env, "checkout", "-q", "--detach", repro);
  const commands = testCommands(dir, env, "--files", files.join(","));
  if (!commands.length) throw new Error(`no command runs the new test ${files.join(", ")}`);
  const count = () => commands.map((c) => Array.from({ length: RUNS }, () => passes(dir, env, c)).filter(Boolean).length);
  const before = count();
  git(dir, env, "checkout", "-q", "--detach", head);
  const after = count();
  const rows = commands.map((c, i) => ({ what: c, before: `${before[i]} of ${RUNS} pass`, after: `${after[i]} of ${RUNS} pass` }));
  if (before.every((n) => n === RUNS)) return { rows, rejected: "the new test passes without the change, so it does not reproduce the problem" };
  if (after.some((n) => n < RUNS)) return { rows, rejected: "the new test still fails with the change" };
  for (const c of testCommands(dir, env, "--base", base).filter((x) => !commands.includes(x))) {
    const isOk = passes(dir, env, c);
    let was = true;
    if (!isOk) {
      git(dir, env, "checkout", "-q", "--detach", base);
      was = passes(dir, env, c);
      git(dir, env, "checkout", "-q", "--detach", head);
    }
    rows.push({ what: c, before: isOk ? "not run" : was ? "pass" : "fail", after: isOk ? "pass" : "fail" });
    if (!isOk && was) return { rows, rejected: "an existing test passes before the change and fails after it" };
  }
  return { rows, rejected: null };
}

/** The new cases and the rest of their skill's cases on both commits. A grader that drops is run again once. */
function proveEvals(o, dir, env, repro, head, cases) {
  let spent = 0;
  const measure = (rev, only) => {
    const left = o.evalMaxCost - spent;
    if (left < 0.01) throw new Error(`the evals reached --eval-max-cost $${o.evalMaxCost}`);
    git(dir, env, "checkout", "-q", "--detach", rev);
    const evalDir = join(dir, "evals-improve");
    for (const c of only) cpSync(join(dir, "evals", c), join(evalDir, c), { recursive: true });
    const out = join(dirname(dir), "eval-result.json");
    rmSync(out, { force: true });
    const r = run(process.execPath, [join(pluginRoot, ".github", "scripts", "eval-guard.mjs"), "--max-cost-usd", left.toFixed(2), "--",
      "claude", "plugin", "eval", dir, "--eval-dir", "evals-improve", "--runs", String(RUNS), "-j", "2", "--ablation", "none", "--scaffold", "--allow-tools", "Write", "Edit", "Bash",
      "--model", o.evalModel, "--judge-model", "sonnet", "--no-publish", "--trust-plugin", "--threshold", String(PASS), "--json", out], { cwd: dir, env: { ...env, SLASH_COMMAND_TOOL_CHAR_BUDGET: "40000" } }); // as evals.yml sets it
    rmSync(evalDir, { recursive: true, force: true });
    if (!existsSync(out)) throw new Error(`the evals wrote no result: ${clip(oneLine(r.err || r.out), 300)}`);
    const doc = JSON.parse(readFileSync(out, "utf8"));
    spent += Number(doc.costUsd ?? 0);
    const scores = new Map();
    for (const c of doc.cases) {
      const runs = c.arms.with ?? [];
      if (runs.length < RUNS || runs.some((x) => x.error && !/maximum number of turns|timed out after/.test(x.error))) throw new Error(`the evals did not finish ${c.name}; run again`);
      const graders = {};
      for (const g of runs.flatMap((x) => x.graders)) graders[g.name] = (graders[g.name] ?? 0) + (g.passed ? 1 : 0);
      scores.set(c.name, { score: runs.reduce((n, x) => n + x.score, 0) / runs.length, graders });
    }
    if (doc.partial || scores.size < only.length) throw new Error("the evals stopped early; raise --eval-max-cost and run again");
    return scores;
  };
  const skills = [...new Set(cases.map((c) => c.split("/")[0]))];
  git(dir, env, "checkout", "-q", "--detach", head);
  const all = skills.flatMap((s) => readdirSync(join(dir, "evals", s)).filter((c) => existsSync(join(dir, "evals", s, c, "prompt.md"))).map((c) => `${s}/${c}`));
  const name = (c) => c.split("/")[1];
  const before = measure(repro, all);
  const rowsOf = (after) => all.map((c) => ({ what: `eval ${c}`, before: before.get(name(c)).score.toFixed(2), after: after ? after.get(name(c)).score.toFixed(2) : "not run" }));
  if (cases.every((c) => before.get(name(c)).score >= PASS)) return { rows: rowsOf(null), usd: spent, rejected: "the new case passes without the change, so it does not reproduce the problem" };
  const after = measure(head, all);
  const dropped = (now, list) => list.filter((c) => Object.entries(before.get(name(c)).graders).some(([g, n]) => (now.get(name(c)).graders[g] ?? 0) < n));
  let down = dropped(after, all);
  if (down.length) {
    const again = measure(head, down);
    down = dropped(again, down);
    for (const [c, s] of again) after.set(c, s);
  }
  const isFixed = cases.every((c) => after.get(name(c)).score >= PASS);
  return { rows: rowsOf(after), usd: spent, rejected: down.length ? `a grader drops in ${down.join(", ")} and stays down on a second run` : isFixed ? null : "the new case still misses the threshold with the change" };
}

// ---------- one run ----------
export function improve(o, say = console.log) {
  const { doc, secrets, slug, prsRead } = collect(o);
  for (const n of doc.notes) say(`note: ${n}`);
  if (!prsRead) throw new Error("the earlier improve PRs could not be read, so a settled problem could be taken again");
  if (!doc.candidates.length) {
    say(`no repeated problem: ${doc.seenOnce} seen once, none twice. No session started.`);
    return { status: "none" };
  }
  say(`${doc.candidates.length} repeated problem(s): ${doc.candidates.map((c) => `${c.problem} (${c.seen.length})`).join(", ")}`);

  const dir = mkdtempSync(join(tmpdir(), "alon-skills-improve-"));
  say(`working in ${dir}`);
  const who = { name: must("git", ["-C", o.repo, "config", "user.name"]), email: must("git", ["-C", o.repo, "config", "user.email"]) };
  const env = bareEnv(dir, who);
  const branch = `improve/${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`;
  const [work, checked, ship] = ["work", "checked", "ship"].map((d) => join(dir, d));
  const hasOrigin = run("git", ["-C", o.repo, "fetch", "-q", "origin", "main"]).ok;
  const base = must("git", ["-C", o.repo, "rev-parse", hasOrigin ? "refs/remotes/origin/main" : "refs/heads/main"]);
  // A copy of one branch into a new repo: no remote, and none of the source's git config or hooks.
  const copy = (from, rev, to, name) => {
    must("git", ["init", "-q", "-b", "main", to], { env });
    git(to, env, "fetch", "-q", from, base);
    git(to, env, "update-ref", "refs/heads/main", "FETCH_HEAD");
    git(to, env, "fetch", "-q", from, rev);
    git(to, env, "checkout", "-q", "-b", name, "FETCH_HEAD");
  };
  copy(o.repo, base, work, branch);
  const candidates = join(dir, "candidates.json");
  writeFileSync(candidates, JSON.stringify(doc, null, 2));

  const s = session(o, work, candidates, env);
  const r = s.result;
  say(`session: ${r?.status ?? "no result"}, $${s.usd.toFixed(2)}`);
  if (!r || !["fixed", "rejected", "none", "report"].includes(r.status)) throw new Error(`the session gave no usable result: ${clip(oneLine(s.text), 300)}`);
  if (r.status === "none") {
    say(`nothing to fix: ${oneLine(r.cause)}`);
    return { status: "none", dir };
  }
  const chosen = doc.candidates.find((c) => c.problem === r.problem);
  if (!chosen) throw new Error(`the session chose ${oneLine(r.problem)}, which is not a repeated problem`);
  if (r.status === "report") {
    say(`${chosen.problem} needs a change a run may not make. Nothing was published.\n${String(r.change ?? "")}`);
    return { status: "report", dir };
  }

  copy(work, branch, checked, branch);
  let head = git(checked, env, "rev-parse", "HEAD");
  let proof = { rows: [], usd: 0, rejected: r.status === "rejected" ? oneLine(r.cause) : null };
  let target = "build-loop";
  if (r.status === "fixed") {
    const problems = diffProblems(checked, env, base, who);
    if (problems.length) throw new Error(`the diff breaks the limits:\n  ${problems.join("\n  ")}`);
    const repro = git(checked, env, "rev-parse", "HEAD~1");
    const added = changed(checked, env, base, repro).map((f) => f.filename);
    const cases = [...new Set(added.map((f) => f.match(/^evals\/([^/]+\/[^/]+)\//)?.[1]).filter(Boolean))];
    const tests = added.filter((f) => !f.startsWith("evals/"));
    if (cases.length) target = cases[0].split("/")[0];
    say("proving the change on both commits");
    if (tests.length) proof = { usd: 0, ...proveTests(checked, env, base, repro, head, tests) };
    if (cases.length && !proof.rejected) {
      const e = proveEvals(o, checked, env, repro, head, cases);
      proof = { ...e, rows: [...proof.rows, ...e.rows] };
    }
    for (const row of proof.rows) say(`  ${row.what}: ${row.before} -> ${row.after}`);
  }
  let title = oneLine(r.title);
  const cell = (t) => oneLine(t).replace(/\|/g, "\\|");
  if (proof.rejected) {
    say(`rejected: ${proof.rejected}`);
    title = `docs(evals): log a rejected change for ${target}`;
    git(checked, env, "checkout", "-q", "-B", branch, base);
    const log = join(checked, REJECTED);
    if (!existsSync(log)) throw new Error(`rejected, and this repo has no ${REJECTED} to log it in: ${proof.rejected}`);
    const evidence = proof.rows.map((x) => `${x.what}: ${x.before} before, ${x.after} after`).join("; ");
    const isTorn = !readFileSync(log, "utf8").endsWith("\n");
    appendFileSync(log, `${isTorn ? "\n" : ""}| ${dayOf(new Date().toISOString())} | ${cell(r.skill || target)} | ${cell(r.change)} | ${cell(`${proof.rejected}. ${evidence}`)} | Rejected by an improve run on \`${chosen.problem}\`. |\n`);
    git(checked, env, "commit", "-q", "-am", title);
    head = git(checked, env, "rev-parse", "HEAD");
    const problems = checkFiles(changed(checked, env, base, head), () => true);
    if (problems.length) throw new Error(`the rejection breaks the limits: ${problems.join("; ")}`);
  }
  const cli = oneLine(run("claude", ["--version"], { shell: process.platform === "win32" }).out);
  const body = [
    "## What and why", "",
    `Problem: \`${chosen.problem}\``, "",
    `Seen ${chosen.seen.length} times: ${chosen.seen.map((x) => `${x.date} (${x.source})`).join(", ")}.`, "",
    oneLine(r.cause), "",
    proof.rejected ? `Rejected: ${proof.rejected}. The change tried: ${oneLine(r.change)}` : oneLine(r.change), "",
    "## Evidence", "",
    ...(proof.rows.length ? ["| Check | Before | After |", "|---|---|---|", ...proof.rows.map((x) => `| ${cell(x.what)} | ${x.before} | ${x.after} |`)] : ["No check was run."]), "",
    `Session on ${o.model}${proof.rows.some((x) => x.what.startsWith("eval ")) ? `, evals on ${o.evalModel}` : ""}, ${cli}. Cost: $${s.usd.toFixed(2)} for the session, $${proof.usd.toFixed(2)} for evals (API-equivalent).`,
  ].join("\n");
  const diff = git(checked, env, "diff", base, head).split("\n").filter((l) => l.startsWith("+")).join("\n");
  // The owner's own address is in the commit metadata, not in these texts.
  const known = git(checked, env, "grep", "-hI", "", base, "--", "*.md", "*.mjs", "*.js", "*.json", "*.yml", "*.yaml");
  const why = leak([title, body, git(checked, env, "log", "--format=%B", `${base}..${head}`), diff].join("\n"), secrets, known);
  if (why) throw new Error(`not published: the change or its text holds ${why}. It is in ${checked}`);
  const bodyFile = join(dir, "pr.md");
  writeFileSync(bodyFile, body);
  const status = proof.rejected ? "rejected" : "fixed";
  if (!o.pr || !slug) {
    say(`${status}, not published (${o.pr ? "no GitHub repo" : "--no-pr"}): branch ${branch} in ${checked}, PR text in ${bodyFile}`);
    return { status, dir, branch, body, title };
  }
  // The tests ran in `checked` and could have left a hook there, so the push starts from a third copy.
  copy(checked, head, ship, branch);
  if (git(ship, env, "rev-parse", "HEAD") !== head) throw new Error("the copy to publish is not the commit that was checked");
  must("git", ["-C", ship, "push", "-q", must("git", ["-C", o.repo, "remote", "get-url", "origin"]), `${branch}:refs/heads/${branch}`]);
  const url = must("gh", ["pr", "create", "--repo", slug, "--base", "main", "--head", branch, "--title", title, "--body-file", bodyFile], { cwd: o.repo });
  say(`${status}: ${url}`);
  return { status, dir, branch, body, title, url };
}

// ---------- command line ----------
export function parse(argv) {
  const [cmd, ...rest] = argv;
  const o = { cmd, repo: process.cwd(), from: [], days: 60, transcripts: !process.env.CI, pr: true, maxCost: null, evalMaxCost: null, maxMinutes: 45, model: "opus", evalModel: "claude-fable-5-2", pluginDir: pluginRoot, home: homedir() };
  const VALUED = { "--repo": "repo", "--from": "from", "--days": "days", "--max-cost": "maxCost", "--eval-max-cost": "evalMaxCost", "--max-minutes": "maxMinutes", "--model": "model", "--eval-model": "evalModel", "--plugin-dir": "pluginDir" };
  if (!["collect", "run"].includes(cmd)) return { error: "usage: improve.mjs collect | run --max-cost <usd> --eval-max-cost <usd> (the header of the file lists the flags)" };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--no-transcripts") o.transcripts = false;
    else if (a === "--no-pr") o.pr = false;
    else if (Object.hasOwn(VALUED, a)) {
      const v = rest[++i];
      if (v === undefined || v.startsWith("--")) return { error: `${a} needs a value` };
      const k = VALUED[a];
      if (k === "from") o.from.push(resolve(v));
      else if (["days", "maxCost", "evalMaxCost", "maxMinutes"].includes(k)) {
        if (!(Number(v) > 0 && Number.isFinite(Number(v)))) return { error: `${a} needs a number above 0` };
        o[k] = Number(v);
      } else o[k] = v;
    } else return { error: `unknown flag ${a}` };
  }
  if (cmd === "run" && (o.maxCost === null || o.evalMaxCost === null)) return { error: "run needs both caps: --max-cost <usd> for the session and --eval-max-cost <usd> for the evals" };
  o.repo = resolve(o.repo);
  o.pluginDir = resolve(o.pluginDir);
  if (!o.from.length) o.from = [o.repo];
  return o;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const o = parse(process.argv.slice(2));
  if (o.error) {
    console.error(o.error);
    process.exit(2);
  }
  try {
    if (o.cmd === "collect") console.log(JSON.stringify(collect(o).doc, null, 2));
    else improve(o);
  } catch (e) {
    console.error(`improve: ${e.message}`);
    process.exit(1);
  }
}

#!/usr/bin/env node
// PreToolUse guard for the alon-skills build loop. hooks/hooks.json runs it before Bash, PowerShell, Write and Edit.
//
// It turns the loop's prose rules into refusals. For a build-loop stage it blocks:
//   - a commit on main or master (commit, merge, cherry-pick, revert, am, pull, rebase) and a push that sends one:
//     main as the destination, a push that names no branch while the repo is on main, git push --all
//   - a force-push (--force, --force-with-lease, -f, +refspec, --mirror)
//   - a branch deletion (git branch -d/-D, git push --delete / :branch / --prune, git update-ref -d refs/heads/...)
//   - skipping git hooks (--no-verify, git commit -n, core.hooksPath, HUSKY=0)
//   - a write to TODO_WORKFLOW.md or docs/handoff.md outside the plan and close stages (plan writes the handoff
//     only to mark a resumed row's "[BLOCKED]" entry as superseded; close writes the log)
//   - a run of the repo's whole test suite: Maven test/verify (and the later phases that run the tests) without
//     -Dtest=/-Dit.test= or -DskipTests, Gradle test/check/build without --tests or "-x test", npm/pnpm/yarn/bun
//     "test" and vitest, jest, pytest or "node --test" with no file argument or name filter. The runner is looked for
//     in every word of a command, so a wrapper in front of it (../scripts/test-lock.sh ./mvnw -B test, timeout,
//     sg docker -c "...") does not hide it. Lint, format, build, spotless and dependency commands pass. The stages
//     run the affected tests (scripts/affected-tests.mjs); the whole suite is CI's job.
//     ALON_SKILLS_ALLOW_FULL_SUITE=1 in the environment of the claude process switches this one rule off. It is for
//     a person who runs a stage by hand; the loop and scripts/autobuild.mjs never set it, and a stage cannot set it
//     for itself, because the hook reads its own environment, not the command's.
// The improve stage (scripts/improve.mjs starts it with ALON_SKILLS_STAGE=improve) has every rule above and these:
//   - no push, no tag and no gh: the launcher publishes, after it has checked the diff
//   - no change to an existing eval, grader or test, the guard, a workflow or the run's own files
//     (scripts/improve-limits.mjs). "Existing" is what HEAD holds, so a committed reproduction is frozen too
//   - no Write, Edit, redirect, known writer or git command outside the run's clone (ALON_SKILLS_ROOT, wherever a cd
//     went) and the temp directory; a target that starts with ~ or a variable counts as outside
//   - no nested claude: its cost would be outside the run's caps
// A refusal is exit code 2 with the reason on stderr; Claude Code hands that text to the model.
// It also refuses what it cannot check: a commit after a cd or a switch it cannot follow, a command longer than
// MAX_COMMAND characters, and, for a process that asked for the guard, hook input it cannot read.
//
// When it applies: to a tool call made by a build-loop stage, and to every tool call of a process started with
// ALON_SKILLS_GUARD=1 (scripts/autobuild.mjs sets it). Any other session is left alone, because the architect
// skill writes TODO_WORKFLOW.md and people delete their own branches.
//
// How a stage is recognized (measured 2026-12-08, CLI 2.1.328): the hook input of a Workflow agent carries
// agent_id, agent_type "workflow-subagent" and the MAIN session's transcript_path. The agent's own transcript is
// <transcript minus .jsonl>/subagents/workflows/<run>/agent-<agent_id>.jsonl. Its first line is on disk before the
// first tool call and holds the stage prompt: the first line of COMMON in workflows/build-loop.js, then
// "Stage: <name>.". That layout is Claude Code internal. If it moves, an in-session run loses the guard. A driver
// run keeps the git rules through ALON_SKILLS_GUARD and refuses every TODO/handoff write, so the plan stage, the
// first to edit TODO_WORKFLOW.md, fails where you can see it.
//
// A driver that runs each stage as its own process (the harness: one `claude -p` per stage) has no agent transcript
// to read, so it names the stage itself: ALON_SKILLS_STAGE=<name> beside ALON_SKILLS_GUARD=1. The name counts only
// with the guard on and only when no transcript names a stage; a value that is not a plain lowercase word is a stage
// that names none. The hook inherits it from the claude process, which a stage's own shell commands cannot change.
//
// Limits: the shell reader splits words, it is not a shell. It sees git by name (no aliases) and a file write
// only as a redirect or a known writer (sed -i, tee, rm, mv, cp, Set-Content and the like). A script that opens
// the file itself (python -c, node -e) passes, and so does gh. git reset and git branch -f can still move main.
// It stops a stage that ignores a rule, not one that sets out to get around it.

import { execFileSync } from "node:child_process";
import { closeSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { frozenReason } from "../scripts/improve-limits.mjs";

const MARKER = "You are one stage of an unattended build loop";
const PROTECTED_BRANCHES = new Set(["main", "master"]);
const WRITERS = { todo: new Set(["plan", "close"]), handoff: new Set(["plan", "close"]), frozen: new Set() };
let isImprove = false; // set at entry; the improve stage has rules of its own
let improveRoot = null; // the clone it may write in
const FILE_NAME = { todo: "TODO_WORKFLOW.md", handoff: "docs/handoff.md" };
const MAX_COMMAND = 100000; // characters; a longer command could outlast the hook's timeout, which lets the call through

// ---------- which stage is calling ----------
function readHead(file, max) {
  let fd;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(max);
    return buf.toString("utf8", 0, readSync(fd, buf, 0, max, 0));
  } catch {
    return null;
  } finally {
    if (fd !== undefined)
      try {
        closeSync(fd);
      } catch {}
  }
}
// Returns the stage name, "unknown" for a build-loop agent whose prompt names none, or null for any other caller.
function stageOf(input) {
  const id = input.agent_id;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id) || typeof input.transcript_path !== "string") return null;
  const runs = join(input.transcript_path.replace(/\.jsonl$/i, ""), "subagents", "workflows");
  const files = [];
  try {
    for (const run of readdirSync(runs)) files.push(join(runs, run, `agent-${id}.jsonl`));
  } catch {}
  for (const file of files) {
    const head = readHead(file, 512 * 1024);
    if (head === null) continue;
    const line = head.split("\n", 1)[0];
    let text;
    try {
      const c = JSON.parse(line).message.content;
      text = typeof c === "string" ? c : c.map((b) => b.text || "").join("\n");
    } catch {
      text = line.replace(/\\n/g, "\n"); // a first line longer than the read: search the raw JSON
    }
    // The marker opens a line of the prompt; a prompt that only quotes the sentence mid-line is not a stage.
    const at = text.search(new RegExp(`(^|\\n)[ \\t]*${MARKER}`));
    if (at < 0) return null;
    const m = text.slice(at).match(/\n\s*Stage: ([a-z]+)\./);
    return m ? m[1] : "unknown";
  }
  return null;
}

// ---------- paths ----------
// Git Bash writes C:\repo as /c/repo; node on Windows would read that as \c\repo on the current drive.
const toNative = (p) => (process.platform === "win32" ? p.replace(/^\/([A-Za-z])(?=\/|$)/, "$1:") : p);
const at = (cwd, p) => resolve(cwd, toNative(p.replace(/\\/g, "/")));
const baseName = (w) => w.replace(/\\/g, "/").split("/").pop().toLowerCase().replace(/\.exe$/, "");
function protectedFile(word, cwd) {
  if (!word) return null;
  const p = at(cwd, word).replace(/\\/g, "/").toLowerCase();
  if (p.endsWith("/todo_workflow.md")) return "todo";
  if (p.endsWith("/docs/handoff.md")) return "handoff";
  return isImprove && frozenAt(at(cwd, word), cwd) ? "frozen" : null;
}
// Why the improve stage may not write this absolute path, or null.
function frozenAt(file, cwd) {
  const rel = relative(cwd, file).replace(/\\/g, "/");
  const path = posix.normalize(`${git(cwd, ["rev-parse", "--show-prefix"]) ?? ""}${rel}`).replace(/(\/\**)+$/, "");
  return frozenReason(path, (p) => git(cwd, ["rev-parse", "--verify", "--quiet", `HEAD:${p}`]) !== null);
}
function isOutside(file, cwd) {
  if (/^(\/dev\/|nul$)/i.test(file)) return false;
  if (/^[~$%]/.test(file)) return true;
  const under = (dir) => !/^\.\.([\\/]|$)|^([A-Za-z]:|[\\/])/.test(relative(dir, at(cwd, file)));
  return !under(improveRoot) && !under(tmpdir());
}
// The first file outside the clone that a known writer would change.
function writesOutside(name, args, cwd) {
  const files = args.filter((a) => !a.startsWith("-")).map((a) => a.replace(/^of=/, ""));
  const isInPlace = (name === "sed" || name === "perl") && args.some((a) => /^-[A-Za-z]*i|^--in-place/.test(a));
  const written = WRITE_CMDS.has(name) ? files : COPY_CMDS.has(name) || isInPlace ? files.slice(-1) : [];
  return written.find((f) => isOutside(f, cwd));
}
const outsideReason = (file) => `blocked a write to ${file}: an improve run writes only in its own clone and the temp directory.`;

// ---------- shell text -> simple commands ----------
// Heredoc and here-string bodies are prose (commit messages mostly), so they are dropped before the split.
// A heredoc fed to a shell is the exception ("bash <<EOF", "cat <<EOF | bash"): its body is commands and stays.
function stripHeredocs(src, ps) {
  const lines = src.split("\n");
  const out = [];
  const unclosed = new Set(); // openers already known to have no closing line, so each is searched for once
  const closing = (from, isEnd, key) => {
    if (unclosed.has(key)) return -1;
    for (let k = from; k < lines.length; k++) if (isEnd(lines[k])) return k;
    unclosed.add(key);
    return -1;
  };
  for (let i = 0; i < lines.length; i++) {
    if (ps) {
      const m = lines[i].match(/@(['"])[ \t\r]*$/);
      const end = m ? closing(i + 1, (l) => l.startsWith(`${m[1]}@`), m[1]) : -1;
      if (end < 0) out.push(lines[i]);
      else {
        out.push(`${lines[i].slice(0, m.index)}''${lines[end].slice(2)}`);
        i = end;
      }
      continue;
    }
    out.push(lines[i]);
    const m = lines[i].match(/(?<!<)<<(?!<)-?\s*(["']?)([A-Za-z_]\w*)\1/);
    if (!m || /(^|[\s|;&(/])(ba|z|da|k)?sh(\s|$)/.test(lines[i])) continue;
    const end = closing(i + 1, (l) => l.trim() === m[2], m[2]);
    if (end > i) i = end;
  }
  return out.join("\n");
}
// The index of the ")" that closes a "$(" whose body starts at i, or the end of the text.
function closeSub(src, i, esc) {
  for (let depth = 1; i < src.length; i++) {
    const c = src[i];
    if (c === esc) i++;
    else if (c === "'") {
      i = src.indexOf("'", i + 1);
      if (i < 0) return src.length;
    } else if (c === '"') {
      for (i++; i < src.length && src[i] !== '"'; i++) {
        if (src[i] === esc) i++;
        else if (src[i] === "$" && src[i + 1] === "(") i = closeSub(src, i + 2, esc);
      }
    } else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return src.length;
}
// One entry per simple command: its words, the files its redirects write to, the command substitutions inside it
// ("$(...)" and backticks, each a script of its own, left in the word as "$()"), and the separator in front of it.
function split(src, ps) {
  const esc = ps ? "`" : "\\";
  const out = [];
  const fresh = () => ({ words: [], targets: [], subs: [], sep: ";" });
  let cmd = fresh();
  let cur = null;
  let target = false;
  const word = () => {
    if (cur === null) return;
    (target ? cmd.targets : cmd.words).push(cur);
    cur = null;
    target = false;
  };
  const end = () => {
    word();
    target = false;
    if (cmd.words.length || cmd.targets.length || cmd.subs.length) {
      out.push(cmd);
      cmd = fresh();
    }
  };
  // i sits on the opener: "$(" closes at its matching ")", a backtick at the next backtick.
  const sub = (i) => {
    const from = src[i] === "$" ? i + 2 : i + 1;
    let to = src[i] === "$" ? closeSub(src, from, esc) : src.indexOf("`", from);
    if (to < 0) to = src.length;
    cmd.subs.push(src.slice(from, to));
    cur = `${cur ?? ""}$()`;
    return to;
  };
  const opensSub = (i) => (src[i] === "$" && src[i + 1] === "(") || (!ps && src[i] === "`");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "'") {
      cur ??= "";
      for (i++; i < src.length && src[i] !== "'"; i++) cur += src[i];
      continue;
    }
    if (c === '"') {
      cur ??= "";
      for (i++; i < src.length && src[i] !== '"'; i++) {
        if (opensSub(i)) {
          i = sub(i);
          continue;
        }
        // In bash double quotes a backslash escapes only $ ` " \ and newline, so "C:\repo" keeps its backslashes.
        if (src[i] === esc && i + 1 < src.length && (ps || '$`"\\\n'.includes(src[i + 1]))) i++;
        cur += src[i];
      }
      continue;
    }
    if (opensSub(i)) {
      i = sub(i);
      continue;
    }
    if (c === esc && i + 1 < src.length) {
      i++;
      if (src[i] === "\r" && src[i + 1] === "\n") i++;
      if (src[i] !== "\n") cur = (cur ?? "") + src[i];
      continue;
    }
    if (c === "#" && cur === null) {
      while (i < src.length && src[i] !== "\n") i++;
      end();
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      word();
      continue;
    }
    if (c === "&" && src[i + 1] === ">") {
      word();
      continue;
    }
    if (c === ">") {
      if (cur !== null && /^(\d+|\*)$/.test(cur)) cur = null; // "2>" and "*>": a stream number, not a word
      else word();
      if (src[i + 1] === ">") i++;
      if (src[i + 1] === "|") i++;
      if (src[i + 1] === "&") {
        i++; // ">&2" copies a stream and writes no file
        while (/[\d-]/.test(src[i + 1] || "")) i++;
        continue;
      }
      target = true;
      continue;
    }
    // A brace opens or closes a block: any brace in PowerShell, one that stands alone in bash ("{}" and "${x}" do not).
    const brace = (c === "{" || c === "}") && (ps || (cur === null && (c === "}" || /\s/.test(src[i + 1] ?? " "))));
    if (c === "\n" || c === ";" || c === "|" || c === "&" || c === "(" || c === ")" || brace) {
      end();
      const two = (c === "&" || c === "|") && src[i + 1] === c;
      if (two) i++;
      // "a &&" then a line break still chains to the next line.
      if (!(c === "\n" && cmd.sep === "&&")) cmd.sep = two ? c + c : c;
      continue;
    }
    cur = (cur ?? "") + c;
  }
  end();
  return out;
}

// ---------- file writers ----------
const WRAPPERS = new Set(["sudo", "env", "command", "exec", "nohup", "time", "nice", "xargs"]);
const CD = new Set(["cd", "pushd", "chdir", "set-location", "sl"]);
// The PowerShell aliases sit beside the commands they stand for.
const WRITE_CMDS = new Set([
  "tee", "truncate", "dd", "rm", "mv", "del", "erase", "move", "ren",
  "set-content", "sc", "add-content", "ac", "out-file", "clear-content", "clc",
  "remove-item", "ri", "move-item", "mi", "rename-item", "rni", "tee-object",
]);
const COPY_CMDS = new Set(["cp", "copy", "cpi", "copy-item"]); // only the destination is written
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!"]); // the command comes after them
const PRINTERS = new Set(["echo", "printf", "write-host", "write-output"]); // "echo git push -f" runs no git
const HUSKY_OFF = /^(HUSKY=0|HUSKY_SKIP_HOOKS=1)$/;
function commandIndex(words) {
  let i = 0;
  while (i < words.length - 1 && (/^[A-Za-z_]\w*=/.test(words[i]) || WRAPPERS.has(baseName(words[i])) || KEYWORDS.has(words[i]))) i++;
  return i;
}
// HUSKY=0 set for a command, exported, or assigned in PowerShell. The text alone, in a message or a grep, is fine.
function skipsHusky(words, head, name) {
  if (words.slice(0, head).some((w) => HUSKY_OFF.test(w))) return true;
  if ((name === "export" || name === "set") && words.slice(head + 1).some((w) => HUSKY_OFF.test(w))) return true;
  return /^\$env:(HUSKY *= *0|HUSKY_SKIP_HOOKS *= *1)$/i.test(words.join(" "));
}
function writerHit(name, args, cwd, mayWrite) {
  const hits = args.map((a, i) => ({ i, kind: protectedFile(a.replace(/^of=/, ""), cwd) })).filter((h) => h.kind && !mayWrite(h.kind));
  if (!hits.length) return null;
  if (WRITE_CMDS.has(name)) return hits[0].kind;
  if (name === "sed" && args.some((a) => /^-[A-Za-z]*i|^--in-place/.test(a))) return hits[0].kind;
  if (name === "perl" && args.some((a) => /^-[A-Za-z]*i/.test(a))) return hits[0].kind;
  if (COPY_CMDS.has(name)) {
    const named = args.findIndex((a) => /^-dest/i.test(a)); // Copy-Item -Destination <file>
    const last = named >= 0 ? named + 1 : args.findLastIndex((a) => !a.startsWith("-"));
    const hit = hits.find((h) => h.i === last);
    if (hit) return hit.kind;
  }
  return null;
}
const writeReason = (kind, stage, what) =>
  kind === "frozen" ? `blocked ${what} a file an improve run may not change: an existing eval, grader or test, the guard, a workflow or the run's own limits. Add a new case or test instead; if the fix needs that file changed, report the patch.` :
  `blocked ${what} ${FILE_NAME[kind]} from ${stage === "unknown" ? "a build-loop stage whose prompt names no stage" : stage ? `the ${stage} stage` : "outside a build-loop stage"}. ` +
  `${kind === "todo" ? "Only the plan and close stages edit it" : "Only the close stage edits it (and the plan stage, to mark a resumed row's blocked entry as superseded)"}; put what you wanted recorded in your result instead.`;

// ---------- git ----------
const GIT_TAKES_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--attr-source"]);
// Every git invocation inside one simple command, wherever it sits (after env, xargs, find -exec ...).
function gitCalls(words) {
  const calls = [];
  for (let i = 0; i < words.length; i++) {
    if (baseName(words[i]) !== "git") continue;
    const g = { dirs: [], config: [], foreign: false, sub: null, args: [] };
    let j = i + 1;
    while (j < words.length && words[j].startsWith("-")) {
      const w = words[j];
      if (w === "-C") g.dirs.push(words[j + 1] || "");
      else if (w === "-c") g.config.push(words[j + 1] || "");
      else if (/^--(git-dir|work-tree)\b/.test(w)) g.foreign = true;
      j += GIT_TAKES_VALUE.has(w) ? 2 : 1;
    }
    g.sub = words[j] ?? null;
    g.args = words.slice(j + 1);
    calls.push(g);
  }
  return calls;
}
const asked = new Map(); // one git process per question, however often a command repeats it
function git(dir, args) {
  const key = [dir, ...args].join("\n");
  if (!asked.has(key)) {
    let answer = null;
    try {
      answer = execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000, windowsHide: true }).trim();
    } catch {}
    asked.set(key, answer);
  }
  return asked.get(key);
}
// Git accepts any unique prefix of a long option, so "--forc" and "--no-veri" count too.
const isNoVerify = (a) => a.startsWith("--no-veri") && "--no-verify".startsWith(a);
function commitSkipsHooks(opts) {
  const longValue = new Set(["--message", "--file", "--author", "--date", "--reuse-message", "--reedit-message", "--fixup", "--squash", "--template", "--cleanup", "--trailer", "--pathspec-from-file"]);
  for (let i = 0; i < opts.length; i++) {
    const a = opts[i];
    if (isNoVerify(a)) return true;
    if (a.startsWith("--")) {
      if (longValue.has(a)) i++;
      continue;
    }
    if (!a.startsWith("-")) continue;
    for (let k = 1; k < a.length; k++) {
      if (a[k] === "n") return true; // git commit -n is --no-verify
      if ("mFCct".includes(a[k])) {
        if (k === a.length - 1) i++; // the value is the next word, and it is not a flag
        break;
      }
      if ("Su".includes(a[k])) break; // the rest of the cluster is this flag's value
    }
  }
  return false;
}
function parsePush(opts, rest) {
  // all: every branch goes. implicit: no branch is named, so the one checked out goes.
  const r = { force: null, del: null, noVerify: false, toProtected: null, all: null, implicit: false };
  const positional = [];
  let tagsOnly = false;
  for (let i = 0; i < opts.length; i++) {
    const a = opts[i];
    if (a.startsWith("--")) {
      if (/^--for/.test(a) || /^--mi/.test(a)) r.force = a;
      if (/^--de/.test(a) || /^--pru/.test(a) || /^--mi/.test(a)) r.del = a;
      if (/^--al/.test(a) || /^--br/.test(a)) r.all = a;
      if (a === "--tags") tagsOnly = true;
      if (isNoVerify(a)) r.noVerify = true;
      if (/^--(repo|push-option|receive-pack|exec)$/.test(a)) i++;
    } else if (a.startsWith("-") && a.length > 1) {
      for (let k = 1; k < a.length; k++) {
        if (a[k] === "f") r.force = a;
        if (a[k] === "d") r.del = a;
        if (a[k] === "o") {
          if (k === a.length - 1) i++;
          break;
        }
      }
    } else positional.push(a);
  }
  const specs = positional.concat(rest).slice(1);
  if (!specs.length && !tagsOnly) r.implicit = true;
  for (const spec of specs) {
    if (spec.startsWith("+")) r.force = spec;
    const s = spec.replace(/^\+/, "");
    const colon = s.indexOf(":");
    if (colon === 0) r.del = spec;
    const dst = (colon >= 0 ? s.slice(colon + 1) : s).replace(/^refs\/heads\//, "");
    if (PROTECTED_BRANCHES.has(dst)) r.toProtected = dst;
    if (dst === "HEAD" || dst === "@" || dst.includes("$")) r.implicit = true; // "HEAD", "$(git branch --show-current)"
  }
  return r;
}
// The branches a commit or an unnamed push would land on: the one a switch earlier in the command names, plus the
// one checked out now unless "&&" ties this command to that switch (after ";" a failed switch leaves the commit
// where it was). "?" when the guard cannot tell.
function landing(g, ctx) {
  if (g.foreign) return ["?"];
  const here = !g.dirs.length && ctx.switched !== undefined;
  const out = here ? [ctx.switched] : [];
  if (here && ctx.chained) return out;
  const dir = g.dirs.reduce((d, x) => at(d, x), ctx.cwd);
  const named = ctx.moved || g.dirs.length > 0; // the command picked the directory
  if (named && /^[\\/]{2}/.test(dir)) return ["?"]; // a network path the command names is not opened
  const head = git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  // No branch name: a detached HEAD is fine; a directory git cannot read is only trusted when the command did not pick it.
  if (head !== null) out.push(head);
  else if (named && git(dir, ["rev-parse", "--git-dir"]) === null) out.push("?");
  return out;
}
function landingReason(what, lands) {
  if (lands.includes("?"))
    return `blocked \`${what}\`: the guard cannot tell which branch it would land on, because the branch or the directory changes inside the same command. Run the switch or the cd as its own command, then run ${what}.`;
  const hit = lands.find((b) => PROTECTED_BRANCHES.has(b));
  if (!hit) return null;
  if (lands.length > 1 && hit !== lands[0])
    return `blocked \`${what}\`: the repo is on ${hit}, and the switch to ${lands[0]} before it is not joined with "&&", so if the switch fails this lands on ${hit}. Run the switch as its own command first.`;
  if (what === "git push") return `blocked a push to ${hit}: the command names no branch and the repo is on ${hit}. Build-loop stages push the task branch only.`;
  return `blocked \`${what}\` on ${hit}. Build-loop stages commit on the task branch only; switch to it as its own command first.`;
}
const NO_VERIFY = "blocked --no-verify. The repo's git hooks run on every commit and push; fix what the hook reports instead of skipping it.";
const HOOKS_PATH = "blocked a core.hooksPath change, which would skip the repo's git hooks. Fix what the hook reports instead.";
const delReason = (how) => `blocked a branch deletion (${how}). Build-loop stages never delete branches; leave it for the owner.`;

function judgeGit(g, ctx, mayWrite, stage) {
  const cut = g.args.indexOf("--");
  const opts = cut >= 0 ? g.args.slice(0, cut) : g.args;
  const rest = cut >= 0 ? g.args.slice(cut + 1) : [];
  if (g.config.some((c) => /^core\.hookspath\s*=/i.test(c))) return HOOKS_PATH;
  if (g.sub !== "commit" && opts.some(isNoVerify)) return NO_VERIFY;
  const switchTo = (to) => {
    ctx.switched = to;
    ctx.chained = true; // until a later command is not joined with "&&"
  };
  if (isImprove && (g.sub === "push" || g.sub === "tag")) return `blocked \`git ${g.sub}\`: an improve run never publishes. Commit; the launcher checks the diff and opens the PR.`;
  switch (g.sub) {
    case "switch":
      if (!g.dirs.length) switchTo(opts.find((a) => !a.startsWith("-")) ?? "?"); // "git switch -" names nothing
      return null;
    case "checkout":
    case "restore":
    case "mv":
    case "rm": {
      const dir = g.dirs.reduce((d, x) => at(d, x), ctx.cwd);
      for (const a of g.args) {
        const kind = protectedFile(a, dir);
        if (kind && !mayWrite(kind)) return writeReason(kind, stage, `\`git ${g.sub}\` on`);
      }
      if (g.sub === "checkout" && cut < 0 && !g.dirs.length) {
        const k = opts.findIndex((a) => /^-[bB]$|^--orphan$/.test(a));
        const to = k >= 0 ? opts[k + 1] : opts.find((a) => !a.startsWith("-"));
        // "git checkout x" may name a branch, a file or a commit. A new or protected branch is taken at its word,
        // "-" and "@{-1}" cannot be followed, and an existing branch is looked up. Anything else is a file or a
        // commit: HEAD stays where it is or leaves every branch.
        if (k >= 0 || PROTECTED_BRANCHES.has(to)) switchTo(to ?? "?");
        else if (opts.includes("-") || /^@/.test(to ?? "")) switchTo("?");
        else if (to && git(ctx.cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${to}`]) !== null) switchTo(to);
      }
      return null;
    }
    case "commit":
    case "merge":
    case "cherry-pick":
    case "revert":
    case "am":
    case "pull":
    case "rebase":
      if (g.sub === "commit" && commitSkipsHooks(opts)) return NO_VERIFY;
      if (opts.some((a) => /^--(abort|quit|dry-run)$/.test(a))) return null;
      return landingReason(`git ${g.sub}`, landing(g, ctx));
    case "push": {
      const p = parsePush(opts, rest);
      if (p.noVerify) return NO_VERIFY;
      if (p.force) return `blocked a force-push (${p.force}). The build loop never rewrites pushed history; push new commits instead.`;
      if (p.del) return delReason(`git push ${p.del}`);
      if (p.toProtected) return `blocked a push to ${p.toProtected}. Build-loop stages push the task branch only.`;
      if (p.all) return `blocked git push ${p.all}, which sends main along with every other branch. Push the task branch by name.`;
      return p.implicit ? landingReason("git push", landing(g, ctx)) : null;
    }
    case "branch": {
      const flag = opts.find((a) => /^--de/.test(a) || /^-[A-Za-z]*[dD][A-Za-z]*$/.test(a));
      return flag ? delReason(`git branch ${flag}`) : null;
    }
    case "update-ref":
      return opts.some((a) => a === "-d" || /^--de/.test(a)) && g.args.some((a) => a.startsWith("refs/heads/")) ? delReason("git update-ref -d") : null;
    case "config":
      return g.args.some((a) => /^core\.hookspath$/i.test(a)) && !g.args.some((a) => /^(--)?(get|get-all|unset|unset-all|list)$/.test(a)) ? HOOKS_PATH : null;
    default:
      return null;
  }
}

// ---------- the whole test suite ----------
const ALLOW_FULL_SUITE = /^(1|true|on|yes)$/i.test(process.env.ALON_SKILLS_ALLOW_FULL_SUITE || "");
const AFFECTED_TESTS = resolve(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "affected-tests.mjs").replace(/\\/g, "/");
// Commands that only read or print their words: "grep -rn 'mvn test' docs", "git log --grep jest", "rm -rf jest".
const NOT_A_RUN = new Set([...PRINTERS, "grep", "egrep", "fgrep", "rg", "cat", "head", "tail", "less", "wc", "ls", "which", "type", "man", "git", "gh", "sed", "awk", "rm", "mkdir", "touch", "chmod"]);
// A word in front of the runner that makes it a package name: "npm i -D vitest", "pip install pytest", "npm ls jest".
const PACKAGE_VERBS = new Set(["install", "i", "add", "remove", "uninstall", "update", "upgrade", "ls", "list", "info", "view", "show", "why", "outdated", "search", "download"]);
const MAVEN_RUNS_TESTS = /^(test|integration-test|verify|package|install|deploy|surefire:test|failsafe:(integration-test|verify))$/;
const GRADLE_RUNS_TESTS = /(^|:)(test|check|build)$/;
const PM_TAKES_VALUE = /^(--prefix|-w|--workspace|-C|--dir|--filter|-F|--cwd)$/;
const RUNNER_INFO = /^(--version|-V|--help|-h|--collect-only|--co|--listTests|--showConfig|--clearCache)$/;
const RUNNER_FILTER = /^(-t|-k|--testNamePattern|--testPathPatterns?|--findRelatedTests|--onlyChanged|-o|--changed|--lf|--last-failed|--test-name-pattern)(=|$)/;
const runnerName = (w) => baseName(w).replace(/\.(cmd|bat)$/, "");
// What a runner word and the words after it run when that is the whole suite, or null: "mvnw test", "npm test".
function wholeSuite(name, args) {
  const positional = args.filter((a) => !a.startsWith("-"));
  if (name === "mvn" || name === "mvnw" || name === "mvnd") {
    const goal = args.find((a) => MAVEN_RUNS_TESTS.test(a));
    const narrowed = args.some((a) => /^-D(test|it\.test)=./.test(a) || /^-D(skipTests|maven\.test\.skip)(=true)?$/.test(a));
    return goal && !narrowed ? `${name} ${goal}` : null;
  }
  if (name === "gradle" || name === "gradlew") {
    const task = positional.find((a) => GRADLE_RUNS_TESTS.test(a));
    const narrowed = args.some((a, i) => /^--tests(=|$)/.test(a) || (/^(-x|--exclude-task)$/.test(a) && /(^|:)test$/.test(args[i + 1] || "")));
    return task && !narrowed ? `${name} ${task}` : null;
  }
  if (name === "npm" || name === "pnpm" || name === "yarn" || name === "bun") {
    const pos = args.filter((a, i) => !a.startsWith("-") && !PM_TAKES_VALUE.test(args[i - 1] || ""));
    if (pos[0] === "workspace") pos.splice(0, 2);
    if (pos[0] === "run" || pos[0] === "run-script") pos.shift();
    const script = pos[0] === "test" || (name === "npm" && (pos[0] === "t" || pos[0] === "tst"));
    return script && pos.length === 1 ? `${name} ${pos[0]}` : null; // a word after the script name is a file or a pattern
  }
  if (name === "vitest" || name === "jest" || name === "pytest" || name === "py.test") {
    if (args.some((a) => RUNNER_INFO.test(a) || RUNNER_FILTER.test(a))) return null;
    if (name === "vitest" && /^(run|watch|dev|related|bench)$/.test(positional[0] || "")) positional.shift();
    return positional.length ? null : name;
  }
  if (name === "node") return args.includes("--test") && !positional.length && !args.some((a) => RUNNER_FILTER.test(a)) ? "node --test" : null;
  return null;
}
function fullSuiteReason(words, head, name) {
  if (NOT_A_RUN.has(name) || (/^-[vV]$/.test(words[head]) && baseName(words[head - 1] || "") === "command")) return null;
  for (let i = head; i < words.length; i++) {
    if (words.slice(head, i).some((w) => PACKAGE_VERBS.has(w))) return null;
    const what = wholeSuite(runnerName(words[i]), words.slice(i + 1));
    if (what)
      return (
        `blocked \`${what}\` with no test filter: it runs the repo's whole test suite, which is CI's job. A build-loop stage runs only the tests its change affects. ` +
        `Run node "${AFFECTED_TESTS}" --base <the task's base commit> and then the commands it prints (exit 3 or 4: run no tests and say so in your result), ` +
        "or name the tests yourself: -Dtest=<Class> (Maven), --tests <Class> (Gradle), a test file argument (npm test, vitest, jest, pytest, node --test). " +
        "A build that must not run tests takes -DskipTests (Maven) or -x test (Gradle)."
      );
  }
  return null;
}

// ---------- one shell command line ----------
const SHELLS = { bash: false, sh: false, zsh: false, dash: false, ksh: false, pwsh: true, powershell: true };
// Command text handed to another shell: bash -c "...", pwsh -Command ..., cmd /c ..., eval ...
function nestedScripts(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const n = baseName(words[i]);
    if (n in SHELLS) {
      const ps = SHELLS[n];
      const j = words.findIndex((w, k) => k > i && (ps ? /^-(c|command)$/i.test(w) : /^-[a-z]*c$/.test(w)));
      if (j > 0 && words[j + 1] !== undefined) out.push({ src: ps ? words.slice(j + 1).join(" ") : words[j + 1], ps });
    } else if (n === "cmd") {
      const j = words.findIndex((w, k) => k > i && /^\/[ck]$/i.test(w));
      if (j > 0) out.push({ src: words.slice(j + 1).join(" "), ps: false });
    } else if (n === "sg" || n === "su" || n === "runuser" || n === "flock") {
      // sg docker -c "cd backend && ./mvnw -B test": the word after -c is a script for a shell
      const j = words.findIndex((w, k) => k > i && (w === "-c" || w === "--command"));
      if (j > 0 && words[j + 1] !== undefined) out.push({ src: words[j + 1], ps: false });
    } else if (n === "eval" || n === "iex" || n === "invoke-expression") {
      out.push({ src: words.slice(i + 1).join(" "), ps: n !== "eval" });
    }
  }
  return out;
}
function judgeShell(source, ps, ctx, mayWrite, stage, depth) {
  for (const cmd of split(stripHeredocs(source, ps), ps)) {
    if (cmd.sep !== "&&") ctx.chained = false;
    // A substitution runs before the command it sits in.
    if (depth < 3)
      for (const inner of cmd.subs) {
        const r = judgeShell(inner, ps, { ...ctx }, mayWrite, stage, depth + 1);
        if (r) return r;
      }
    for (const t of cmd.targets) {
      const kind = protectedFile(t, ctx.cwd);
      if (kind && !mayWrite(kind)) return writeReason(kind, stage, "a shell redirect to");
      if (isImprove && isOutside(t, ctx.cwd)) return outsideReason(t);
    }
    const words = cmd.words;
    if (!words.length) continue;
    const head = commandIndex(words);
    const name = baseName(words[head]);
    if (skipsHusky(words, head, name)) return "blocked HUSKY=0, which skips the repo's git hooks. Fix what the hook reports instead.";
    if (isImprove && name === "gh") return "blocked gh: an improve run has no GitHub access. The launcher reads GitHub before it and opens the PR after it.";
    if (isImprove && name === "claude") return "blocked claude: a nested session or eval is outside the run's cost caps. The launcher runs the eval cases.";
    if (CD.has(name)) {
      const to = words.slice(head + 1).find((w) => !/^-|^\/d$/i.test(w));
      if (to) {
        ctx.cwd = at(ctx.cwd, to);
        ctx.moved = true;
      }
      continue;
    }
    if (depth < 3)
      for (const inner of nestedScripts(words)) {
        const r = judgeShell(inner.src, inner.ps, { ...ctx }, mayWrite, stage, depth + 1);
        if (r) return r;
      }
    const kind = writerHit(name, words.slice(head + 1), ctx.cwd, mayWrite);
    if (kind) return writeReason(kind, stage, `\`${name}\` on`);
    const outside = isImprove && writesOutside(name, words.slice(head + 1), ctx.cwd);
    if (outside) return outsideReason(outside);
    const suite = ALLOW_FULL_SUITE ? null : fullSuiteReason(words, head, name);
    if (suite) return suite;
    const calls = PRINTERS.has(name) ? [] : gitCalls(words);
    if (calls.length && words.some((w) => /^SKIP=./.test(w))) return "blocked SKIP=, which skips the repo's pre-commit hooks. Fix what the hook reports instead.";
    for (const g of calls) {
      if (isImprove && (g.foreign || isOutside(g.dirs.reduce((d, x) => at(d, x), ctx.cwd), ctx.cwd))) return "blocked git in another repo: an improve run uses git only in its own clone.";
      const r = judgeGit(g, ctx, mayWrite, stage);
      if (r) return r;
    }
  }
  return null;
}

// ---------- entry ----------
function judge(input, stage) {
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  const t = input.tool_input || {};
  if (isImprove) improveRoot = process.env.ALON_SKILLS_ROOT || (git(cwd, ["rev-parse", "--show-toplevel"]) ?? cwd);
  const mayWrite = (kind) => WRITERS[kind].has(stage);
  if (input.tool_name === "Bash" || input.tool_name === "PowerShell") {
    const command = String(t.command ?? "");
    if (command.length > MAX_COMMAND)
      return `blocked a command of ${command.length} characters: the guard reads at most ${MAX_COMMAND}. Put the long text in a file with the Write tool and run a short command.`;
    return judgeShell(command, input.tool_name === "PowerShell", { cwd, moved: false, switched: undefined, chained: false }, mayWrite, stage, 0);
  }
  if (typeof t.file_path === "string") {
    const kind = protectedFile(t.file_path, cwd);
    if (kind && !mayWrite(kind)) return writeReason(kind, stage, input.tool_name === "Write" ? "a write to" : "an edit to");
    if (isImprove && isOutside(t.file_path, cwd)) return outsideReason(t.file_path);
  }
  return null;
}

const forced = /^(1|true|on|yes)$/i.test(process.env.ALON_SKILLS_GUARD || "");
let input = null;
try {
  input = JSON.parse(readFileSync(0, "utf8"));
} catch {}
let reason = null;
if (input === null || typeof input !== "object") {
  // No readable hook input. A process that asked for the guard is refused; any other session is left alone.
  if (forced) reason = "could not read the hook input for this tool call, and the guard refuses what it cannot check.";
} else {
  let stage = null;
  try {
    stage = stageOf(input);
  } catch {}
  const named = process.env.ALON_SKILLS_STAGE;
  if (!stage && forced && named) stage = /^[a-z]+$/.test(named) ? named : "unknown";
  isImprove = stage === "improve";
  if (stage || forced) {
    try {
      reason = judge(input, stage);
    } catch (e) {
      reason = `could not read this ${input.tool_name} call (${e.message}), and the guard refuses what it cannot check. Run a simpler command.`;
    }
  }
}
if (reason) {
  process.stderr.write(`alon-skills guard: ${reason}\n`);
  process.exitCode = 2;
}

// A stand-in `claude` for tests/build-loop-verify-e2e.test.mjs. scripts/autobuild.mjs starts it as it would start
// Claude Code; it runs the real workflows/build-loop.js in the current repo and plays each stage with git and node, no
// model. Every decision stays with the workflow: the stub writes the status, keeps or removes the state, and records
// a checkpoint only as the stage prompt says. A stage it does not know throws, so a new stage cannot pass unseen.
//   STUB_REPO     the repo path as the driver got it (names the journal's project directory)
//   STUB_BROKEN   set: the build writes the wrong greeting, unless its prompt carries the last verify's failure

import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CALL_MS = 10000; // no single git or node call may hang the stub
const VERIFY_SKILL = ".claude/skills/verify/SKILL.md";
const TODO = "TODO_WORKFLOW.md";
const ID = "1.1";
const STATE = `.build-loop/${ID}.json`;
const read = (file) => readFileSync(file, "utf8");
const git = (...args) => execFileSync("git", args, { encoding: "utf8", timeout: CALL_MS }).trim();
const must = (text, re, what) => {
  const m = re.exec(text);
  if (!m) throw new Error(`the prompt has no ${what}`);
  return m[1];
};

const rowLine = () => read(TODO).split("\n").find((l) => l.startsWith(`| ${ID} |`));
const cells = () => rowLine().split("|").map((c) => c.trim()); // "", id, task, ref, status, branch, ""
function setStatus(status) {
  const c = cells();
  c[4] = status;
  writeFileSync(TODO, read(TODO).replace(rowLine(), () => c.join(" | ").trim()));
}
function commit(stage, subject) {
  git("add", "-A");
  // A rebuilt row's checkpoint can leave the state file as it was; its trailer is still recorded.
  git("commit", "-q", "--allow-empty", "-m", subject, "-m", `Build-Loop-Stage: ${ID} ${stage}`);
  return git("log", "-1", "--format=%h");
}
function checkpoint(prompt, stage, artifacts = {}) {
  if (!prompt.includes("Checkpoint, your last step")) return;
  const state = JSON.parse(read(STATE));
  if (!state.completedStages.includes(stage)) state.completedStages.push(stage);
  Object.assign(state.artifacts, artifacts);
  writeFileSync(STATE, JSON.stringify(state));
  commit(stage, `chore(build-loop): ${ID} ${stage} done`);
}

const stages = {
  plan(prompt) {
    const none = (stopReason) => ({ taskId: null, stopReason, staleBlocked: null, resuming: false, verifySkill: null });
    if (git("status", "--short")) return none("dirty tree");
    const [, , , , status, branch] = cells();
    const isResume = status.startsWith("[BLOCKED]") && prompt.includes(`because the owner named "${ID}"`);
    if (status !== "[ ]" && !isResume) return none(`${ID} is ${status}`);
    const taskRow = rowLine();
    let state;
    if (isResume) {
      git("switch", "-q", branch);
      state = JSON.parse(read(STATE));
    } else {
      state = { taskId: ID, profile: null, baseCommit: git("rev-parse", "HEAD"), branch, completedStages: ["plan"], artifacts: {} };
      git("switch", "-q", "-c", branch);
      mkdirSync(dirname(STATE), { recursive: true });
      writeFileSync(STATE, JSON.stringify(state));
    }
    setStatus("[IN PROGRESS]");
    commit("plan", `docs: TODO ${ID} in progress`);
    return {
      taskId: ID, taskRow, branch, baseCommit: state.baseCommit, docsToRead: [], leftForThisTask: [], commands: { test: "npm test" },
      resuming: isResume, completedStages: state.completedStages, artifacts: state.artifacts, storedProfile: state.profile,
      verifySkill: existsSync(VERIFY_SKILL) ? VERIFY_SKILL : null, stopReason: null, staleBlocked: null,
    };
  },
  build(prompt) {
    const isFixed = !process.env.STUB_BROKEN || prompt.includes("It failed on this row's last attempt: ");
    writeFileSync("src/greet.mjs", `console.log(\`${isFixed ? "Hello" : "Howdy"}, \${process.argv[2]}!\`);\n`);
    const hash = commit("build", "feat: change the greeting");
    checkpoint(prompt, "build", { failingTests: [] });
    return { ok: true, commits: [hash], testsPassed: true, failingTests: [], lintPassed: true, deviations: [], blockedReason: null };
  },
  measure(prompt) {
    const base = must(prompt, /git diff --name-only (\w+)\.\.HEAD/, "base commit");
    const files = git("diff", "--name-only", `${base}..HEAD`, "--", "src").split("\n").filter(Boolean);
    const measure = { filesChanged: files.length, linesChanged: 2, docsOnly: false, behaviorChanged: files.length > 0, touchesTrustBoundary: false, trustPaths: [], ddlFiles: [] };
    checkpoint(prompt, "measure", { measure });
    return measure;
  },
  // Follows the fixture's own skill: run its command, compare with the output it names.
  verify(prompt) {
    const skill = read(must(prompt, /^Read (\S+) and follow it/m, "verify skill to read"));
    const script = must(skill, /^Run: node (.+)$/m, "command in the skill").split(" ");
    const want = must(skill, /^Expect: (.+)$/m, "expected output in the skill");
    const r = spawnSync(process.execPath, script, { encoding: "utf8", timeout: CALL_MS });
    const saw = `node ${script.join(" ")}: expected ${want} saw ${r.stdout.trim()}`;
    const failures = r.status === 0 && r.stdout.trim() === want ? [] : [saw];
    checkpoint(prompt, "verify", { verifyFailures: failures });
    return { verdict: failures.length ? "fail" : "pass", ran: [saw], failures, skipped: [] };
  },
  close(prompt) {
    setStatus(`${must(prompt, /set Status to "(.*)" followed by ONE line/, "status to write")} head ${git("log", "-1", "--format=%h")}`);
    if (prompt.includes("git rm -r -q --ignore-unmatch")) git("rm", "-r", "-q", "--ignore-unmatch", STATE);
    return { ok: true, commit: commit("close", `docs: TODO ${ID} closed`) };
  },
  review: () => ({ verdict: "pass", blocking: [], advisory: [] }),
};

const wfArgs = JSON.parse(must(readFileSync(0, "utf8"), /args (\{.*\})\. Wait for it/, "workflow args"));

// The journal Claude Code would write: the driver's ledger learns the stages from it.
const run = join(homedir(), ".claude", "projects", process.env.STUB_REPO.replace(/[^A-Za-z0-9]/g, "-"), randomUUID(), "subagents", "workflows", "wf_stub");
mkdirSync(run, { recursive: true });
const journal = (entry) => appendFileSync(join(run, "journal.jsonl"), JSON.stringify(entry) + "\n");
let calls = 0;
const agent = async (prompt, { label, phase }) => {
  const stage = label.split(":")[0];
  if (!stages[stage]) throw new Error(`the stub plays no stage "${label}"`);
  const key = `k${calls++}`;
  journal({ type: "started", key, agentId: key, label, phase });
  const result = stages[stage](prompt);
  journal({ type: "result", key, agentId: key, result });
  return result;
};

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const source = read(join(root, "workflows", "build-loop.js")).replace(/^export (const meta\b)/m, "$1");
const AsyncFunction = (async () => {}).constructor;
const workflow = new AsyncFunction("agent", "parallel", "log", "args", "budget", source);
const result = await workflow(agent, (fns) => Promise.all(fns.map((fn) => fn())), () => {}, wfArgs, { total: 0, remaining: () => Infinity });
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0, num_turns: 1, session_id: "stub", result: JSON.stringify(result) }));

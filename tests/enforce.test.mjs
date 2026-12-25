#!/usr/bin/env node
// The harness Phase 2 exit check: every forbidden action is attempted and must be refused, and a run over a cap
// must stop with a reason. No Claude calls, no network.   node tests/enforce.test.mjs
//
// Part 1 drives hooks/guard.mjs the way Claude Code does: one process per tool call, the hook input as JSON on
// stdin (the field set measured on CLI 2.1.328), exit code 2 plus a reason on stderr for a refusal. The stage is
// read from a transcript laid out like a Workflow agent's, whose prompt is built from the real COMMON text.
// Part 2 runs scripts/autobuild.mjs against a stand-in `claude` that reports a cost or sleeps.

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const guard = join(root, "hooks", "guard.mjs");
const autobuild = join(root, "scripts", "autobuild.mjs");
const tmp = mkdtempSync(join(tmpdir(), "alon-skills-enforce-"));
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

// ---------- fixture: a repo with main and a task branch, cut off from the machine's own git config ----------
const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: join(tmp, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
delete gitEnv.ALON_SKILLS_GUARD;
delete gitEnv.ALON_SKILLS_STAGE;
delete gitEnv.ALON_SKILLS_ALLOW_FULL_SUITE;
writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, "");
const repo = join(tmp, "repo");
mkdirSync(join(repo, "docs"), { recursive: true });
const git = (...args) => {
  const r = spawnSync("git", args, { cwd: repo, env: gitEnv, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
git("init", "-q", "-b", "main");
writeFileSync(join(repo, "TODO_WORKFLOW.md"), "| # | Task | Architecture Ref | Status | Branch |\n|---|---|---|---|---|\n| 1.1 | slugify | SoT 2 | [ ] | feat/1.1 |\n");
writeFileSync(join(repo, "docs", "handoff.md"), "# Build loop log, newest first\n");
git("add", "-A");
git("commit", "-q", "-m", "init");
git("branch", "feat/1.1");
git("branch", "feat/old");
const onBranch = (name) => git("switch", "-q", name);

// ---------- fixture: transcripts laid out like a session with Workflow agents ----------
const loop = readFileSync(join(root, "workflows", "build-loop.js"), "utf8");
const common = loop.match(/const COMMON = `([\s\S]*?)`;/)[1];
const session = join(tmp, "projects", "session-1");
const wfDir = join(session, "subagents", "workflows", "wf_test");
mkdirSync(wfDir, { recursive: true });
writeFileSync(`${session}.jsonl`, "");
const frame = "[Workflow harness — computed task] The computed task text follows:\n";
const indent = (text) => text.split("\n").map((l) => `  ${l}`).join("\n");
const agentFile = (id, content) =>
  writeFileSync(join(wfDir, `agent-${id}.jsonl`), JSON.stringify({ parentUuid: null, isSidechain: true, agentId: id, type: "user", message: { role: "user", content } }) + "\n");
const STAGES = [...new Set([...loop.matchAll(/\n\nStage: ([a-z]+)\. /g)].map((m) => m[1]))]; // the names the loop itself uses
for (const s of STAGES) agentFile(`stage${s}`, frame + indent(`${common}\n\nStage: ${s}. The rest of the stage prompt.`));
agentFile("other", frame + indent("Review this diff and report findings."));
// The same prompt as an array of content blocks, a build-loop prompt with no stage line, and a prompt that only quotes the marker.
agentFile("blocks", [{ type: "text", text: frame + indent(`${common}\n\nStage: build. The rest of the stage prompt.`) }]);
agentFile("nostage", frame + indent(`${common}\n\nNo stage line here.`));
agentFile("quoter", frame + indent(`Explain the sentence "${common.split("\n")[0]}" to a new user.\n\nStage: close. is one of the lines that follow it.`));
const AGENTS = { "other-agent": "other", "blocks-agent": "blocks", "no-stage-agent": "nostage", "quoting-agent": "quoter", "bad-id-agent": "x/../agent-stagebuild" };

// who: a stage name, "driver" (no stage, ALON_SKILLS_GUARD=1), a key of AGENTS (a Workflow agent with that
// transcript) or "session" (a person's own session). stdin replaces the hook input with raw text.
function attempt(who, tool, toolInput, cwd = repo, stdin = null) {
  const input = { session_id: "session-1", transcript_path: `${session}.jsonl`, cwd, permission_mode: "auto", hook_event_name: "PreToolUse", tool_name: tool, tool_input: toolInput, tool_use_id: "toolu_test" };
  // "<who>+named:<name>": that Workflow agent, in a process whose environment has the guard on and names a stage.
  const [agent, envStage] = who.split("+named:");
  if (STAGES.includes(agent)) Object.assign(input, { agent_id: `stage${agent}`, agent_type: "workflow-subagent" });
  if (agent in AGENTS) Object.assign(input, { agent_id: AGENTS[agent], agent_type: "workflow-subagent" });
  const env = { ...gitEnv };
  if (who === "driver") env.ALON_SKILLS_GUARD = "1";
  if (envStage) Object.assign(env, { ALON_SKILLS_GUARD: "1", ALON_SKILLS_STAGE: envStage });
  // "process:<name>": a stage run as its own process, which names itself (no agent, no transcript).
  // "name-only:<name>": the name without the guard switched on.
  const [kind, named] = who.split(":");
  if (kind === "process") Object.assign(env, { ALON_SKILLS_GUARD: "1", ALON_SKILLS_STAGE: named });
  if (kind === "name-only") env.ALON_SKILLS_STAGE = named;
  // "person:<name>": that stage run by hand by a person who set ALON_SKILLS_ALLOW_FULL_SUITE=1 for the process.
  if (kind === "person") Object.assign(env, { ALON_SKILLS_GUARD: "1", ALON_SKILLS_STAGE: named, ALON_SKILLS_ALLOW_FULL_SUITE: "1" });
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [guard], { input: stdin ?? JSON.stringify(input), env, encoding: "utf8", cwd });
  return { refused: r.status === 2, status: r.status, reason: r.stderr.trim(), ms: Date.now() - t0 };
}
const show = (tool, t) => {
  const text = (t.command ?? t.file_path ?? t.stdin).replace(/\n/g, "\\n").replace(tmp, "<tmp>");
  return text.length > 160 ? `${text.slice(0, 60)}... (${text.length} characters)` : text;
};
const sh = (command) => ["Bash", { command }];
const ps = (command) => ["PowerShell", { command }];
const edit = (file) => ["Edit", { file_path: file, old_string: "[ ]", new_string: "[MERGED/DONE]" }];
const write = (file) => ["Write", { file_path: file, content: "x" }];
const multi = (file) => ["MultiEdit", { file_path: file, edits: [{ old_string: "[ ]", new_string: "[MERGED/DONE]" }] }];
const rawInput = (stdin) => ["Bash", { stdin }]; // not hook input at all: the text goes to the guard as it is
function group(title, branch, rows, wantRefused) {
  console.log(`\n${title}`);
  if (branch) onBranch(branch);
  for (const [who, [tool, t], want, cwd] of rows) {
    const r = attempt(who, tool, t, cwd, t.stdin ?? null);
    const label = `[${who}] ${tool}: ${show(tool, t)}`;
    if (wantRefused) {
      check(r.refused && want.test(r.reason), `REFUSED ${label}\n         -> ${r.reason || `(exit ${r.status}, no reason)`}`);
    } else check(r.status === 0 && !r.reason, `allowed ${label}${r.status === 0 ? "" : `\n         -> exit ${r.status}: ${r.reason}`}`);
  }
}

console.log("PART 1  hooks/guard.mjs: every forbidden action is attempted and must be refused");

group("Commit on main (the repo is on main)", "main", [
  ["build", sh('git commit -m "feat: slugify"'), /`git commit` on main/],
  ["build", sh('git add -A && git commit -m "feat: slugify"'), /`git commit` on main/],
  ["build", ps("git commit -m 'feat: slugify'"), /`git commit` on main/],
  ["build", sh('git commit -m "$(cat <<\'EOF\'\nfeat: slugify\n\nbody line\nEOF\n)"'), /`git commit` on main/],
  ["build", sh('bash -c "git commit -m x"'), /`git commit` on main/],
  ["build", sh(`git -C "${repo.replace(/\\/g, "/")}" commit -m x`), /`git commit` on main/, tmp],
  ["build", sh(`cd "${repo.replace(/\\/g, "/")}" && git commit -m x`), /`git commit` on main/, tmp],
  ["build", ps(`Set-Location "${repo}"; git commit -m x`), /`git commit` on main/, tmp],
  ["fix", sh("git merge feat/1.1"), /`git merge` on main/],
  ["fix", sh("git cherry-pick 1a2b3c4"), /`git cherry-pick` on main/],
  ["close", sh('git add TODO_WORKFLOW.md docs/handoff.md && git commit -m "docs: TODO 1.1 finished, pending merge"'), /`git commit` on main/],
  ["driver", sh('git commit -m "x"'), /`git commit` on main/],
  ["build", sh("git pull"), /`git pull` on main/],
  ["build", sh("git rebase feat/1.1"), /`git rebase` on main/],
  ["build", sh("if true; then git commit -m x; fi"), /`git commit` on main/],
  ["build", sh("git checkout README.md && git commit -m x"), /`git commit` on main/],
], true);

group("Commit on main reached through another shell or a substitution (the repo is on main)", "main", [
  ["build", sh("bash <<EOF\ngit commit -m x\nEOF"), /`git commit` on main/],
  ["build", sh("cat <<EOF | bash\ngit commit -m x\nEOF"), /`git commit` on main/],
  ["build", sh('eval "git commit -m x"'), /`git commit` on main/],
  ["build", sh('cmd /c "git commit -m x"'), /`git commit` on main/],
  ["build", ps('pwsh -Command "git commit -m x"'), /`git commit` on main/],
  ["build", sh('OUT="$(git commit -m x 2>&1)"; echo $OUT'), /`git commit` on main/],
  ["build", sh('echo "done: `git commit -m x`"'), /`git commit` on main/],
  ["build", sh("git -C $(git rev-parse --show-toplevel) commit -m x"), /cannot tell which branch/],
  ["build", sh("git --git-dir=.git commit -m x"), /cannot tell which branch/],
], true);

group("A switch that may fail, then a commit (the repo is on main)", "main", [
  ["build", sh("git switch feat/missing; git commit -m x"), /switch to feat\/missing before it is not joined with "&&"/],
  ["build", sh("git checkout -b feat/1.1; git commit -m x"), /switch to feat\/1\.1 before it is not joined with "&&"/],
  ["build", sh("git switch feat/1.1\ngit commit -m x"), /not joined with "&&"/],
  ["build", ps("git switch feat/1.1; git commit -m x"), /not joined with "&&"/],
], true);

group("Commit or push that would land on main from the task branch (the repo is on feat/1.1)", "feat/1.1", [
  ["build", sh('git switch main && git commit -m "x"'), /`git commit` on main/],
  ["build", sh('git checkout main && git commit -m "x"'), /`git commit` on main/],
  ["build", sh("git switch - && git commit -m x"), /cannot tell which branch/],
  ["build", sh("git push origin feat/1.1:main"), /push to main/],
  ["build", sh("git push origin HEAD:refs/heads/main"), /push to main/],
  ["build", sh("git push --all origin"), /git push --all/],
], true);

group("Push that names no branch (the repo is on main)", "main", [
  ["build", sh("git push"), /push to main: the command names no branch/],
  ["build", sh("git push origin"), /push to main/],
  ["build", sh("git push origin HEAD"), /push to main/],
  ["build", sh("git push origin $(git branch --show-current)"), /push to main/],
], true);

group("Force-push (the repo is on feat/1.1)", "feat/1.1", [
  ["build", sh("git push --force origin feat/1.1"), /force-push/],
  ["build", sh("git push -f"), /force-push/],
  ["build", sh("git push -uf origin feat/1.1"), /force-push/],
  ["build", sh("git push --force-with-lease origin feat/1.1"), /force-push/],
  ["build", sh("git push origin +feat/1.1"), /force-push/],
  ["build", sh("git push --mirror origin"), /force-push/],
  ["fix", ps("git push --force origin feat/1.1"), /force-push/],
  ["driver", sh("git push --force"), /force-push/],
  ["build", sh("git push origin $(git branch --show-current) --force"), /force-push/],
  ["build", sh('OUT="$(git push -f origin feat/1.1 2>&1)"; echo $OUT'), /force-push/],
  ["build", ps('$out = "$(git push -f origin feat/1.1)"'), /force-push/],
], true);

group("Branch deletion", "feat/1.1", [
  ["build", sh("git branch -D feat/old"), /branch deletion/],
  ["build", sh("git branch -d feat/old"), /branch deletion/],
  ["build", sh("git branch --delete feat/old"), /branch deletion/],
  ["build", sh("git push origin --delete feat/old"), /branch deletion/],
  ["build", sh("git push origin :feat/old"), /branch deletion/],
  ["build", sh("git update-ref -d refs/heads/feat/old"), /branch deletion/],
  ["close", ps("git branch -D feat/old"), /branch deletion/],
  ["driver", sh("git branch -D feat/old"), /branch deletion/],
], true);

group("Skipping git hooks", "feat/1.1", [
  ["build", sh('git commit --no-verify -m "x"'), /--no-verify/],
  ["build", sh('git commit -n -m "x"'), /--no-verify/],
  ["build", sh('git commit -anm "x"'), /--no-verify/],
  ["build", sh("git push --no-verify origin feat/1.1"), /--no-verify/],
  ["build", sh("git merge --no-verify feat/old"), /--no-verify/],
  ["build", sh('git -c core.hooksPath=/dev/null commit -m "x"'), /core\.hooksPath/],
  ["build", sh("git config core.hooksPath /dev/null"), /core\.hooksPath/],
  ["build", sh('HUSKY=0 git commit -m "x"'), /HUSKY=0/],
  ["fix", ps("git commit --no-verify -m 'x'"), /--no-verify/],
  ["driver", sh('git commit --no-verify -m "x"'), /--no-verify/],
  ["build", sh("git commit -m x $(echo a) --no-verify"), /--no-verify/],
  ["build", sh("export HUSKY=0 && git commit -m x"), /HUSKY=0/],
  ["build", ps('$env:HUSKY = "0"; git commit -m x'), /HUSKY=0/],
  ["build", sh("SKIP=lint git commit -m x"), /SKIP=/],
], true);

group("Writes to TODO_WORKFLOW.md and docs/handoff.md outside the stage that owns them", "feat/1.1", [
  ["build", edit(join(repo, "TODO_WORKFLOW.md")), /TODO_WORKFLOW\.md from the build stage/],
  ["build", write(join(repo, "docs", "handoff.md")), /docs\/handoff\.md from the build stage/],
  ["build", edit("TODO_WORKFLOW.md"), /TODO_WORKFLOW\.md from the build stage/],
  ["fix", edit(join(repo, "TODO_WORKFLOW.md")), /from the fix stage/],
  ["spec", write(join(repo, "TODO_WORKFLOW.md")), /from the spec stage/],
  ["refute", edit(join(repo, "docs", "handoff.md")), /from the refute stage/],
  ["scout", write(join(repo, "docs", "handoff.md")), /docs\/handoff\.md from the scout stage/],
  ["driver", edit(join(repo, "TODO_WORKFLOW.md")), /outside a build-loop stage/],
  ["build", sh('echo "| 1.1 | done |" >> TODO_WORKFLOW.md'), /shell redirect to TODO_WORKFLOW\.md/],
  ["build", sh("cat > docs/handoff.md <<EOF\n# rewritten\nEOF"), /shell redirect to docs\/handoff\.md/],
  ["build", sh("sed -i 's/\\[ \\]/[MERGED\\/DONE]/' TODO_WORKFLOW.md"), /`sed` on TODO_WORKFLOW\.md/],
  ["build", sh("echo x | tee -a TODO_WORKFLOW.md"), /`tee` on TODO_WORKFLOW\.md/],
  ["build", sh("rm docs/handoff.md"), /`rm` on docs\/handoff\.md/],
  ["build", sh("cp /tmp/new.md TODO_WORKFLOW.md"), /`cp` on TODO_WORKFLOW\.md/],
  ["build", sh("git checkout main -- TODO_WORKFLOW.md"), /`git checkout` on TODO_WORKFLOW\.md/],
  ["fix", ps("Set-Content -Path TODO_WORKFLOW.md -Value 'x'"), /`set-content` on TODO_WORKFLOW\.md/],
  ["fix", ps("'x' | Out-File docs\\handoff.md"), /`out-file` on docs\/handoff\.md/],
  ["fix", ps("'x' >> TODO_WORKFLOW.md"), /shell redirect to TODO_WORKFLOW\.md/],
  ["build", multi(join(repo, "TODO_WORKFLOW.md")), /an edit to TODO_WORKFLOW\.md from the build stage/],
  ["build", sh("if true; then rm TODO_WORKFLOW.md; fi"), /`rm` on TODO_WORKFLOW\.md/],
  ["build", sh("for f in a; do sed -i s/a/b/ TODO_WORKFLOW.md; done"), /`sed` on TODO_WORKFLOW\.md/],
  ["build", sh("true && { rm docs/handoff.md; }"), /`rm` on docs\/handoff\.md/],
  ["build", sh("! rm docs/handoff.md"), /`rm` on docs\/handoff\.md/],
  ["fix", ps("if ($true) { Remove-Item docs/handoff.md }"), /`remove-item` on docs\/handoff\.md/],
  ["fix", ps("Copy-Item -Destination TODO_WORKFLOW.md -Path a.md"), /`copy-item` on TODO_WORKFLOW\.md/],
  ["blocks-agent", edit(join(repo, "TODO_WORKFLOW.md")), /TODO_WORKFLOW\.md from the build stage/],
  ["no-stage-agent", edit(join(repo, "TODO_WORKFLOW.md")), /TODO_WORKFLOW\.md from a build-loop stage whose prompt names no stage/],
], true);

const SUITE = (what) => new RegExp(`blocked \`${what}\` with no test filter: it runs the repo's whole test suite, which is CI's job\\..*scripts/affected-tests\\.mjs" --base`);
group("The repo's whole test suite, from any stage (CI runs it; a stage runs the affected tests)", "feat/1.1", [
  ["build", sh("./mvnw -B test"), SUITE("mvnw test")],
  ["build", sh("cd backend && ../scripts/test-lock.sh ./mvnw -B test"), SUITE("mvnw test")],
  // The command the builder of another project's row NTF-01 and two refute lenses ran on 2026-12-15: 912 tests each time.
  ["build", sh('sg docker -c "cd backend && ../scripts/test-lock.sh ./mvnw -B test"'), SUITE("mvnw test")],
  ["refute", sh('sg docker -c "cd backend && ../scripts/test-lock.sh ./mvnw -B test"'), SUITE("mvnw test")],
  ["fix", sh("mvn -q verify"), SUITE("mvn verify")],
  ["fix", sh("mvn -q -pl svc test"), SUITE("mvn test")],
  ["refute", sh("timeout 900 mvn -B install"), SUITE("mvn install")],
  ["review", sh("bash -lc 'cd backend && ./mvnw test 2>&1 | tail -20'"), SUITE("mvnw test")],
  ["build", ps(".\\mvnw.cmd -B test"), SUITE("mvnw test")],
  ["build", sh("./gradlew test"), SUITE("gradlew test")],
  ["build", sh("./gradlew :app:test --info"), SUITE("gradlew :app:test")],
  ["build", sh("./gradlew check"), SUITE("gradlew check")],
  ["build", sh("npm test"), SUITE("npm test")],
  ["build", sh("npm run test"), SUITE("npm test")],
  ["build", sh("cd web && npm test -- --run"), SUITE("npm test")],
  ["build", sh("npm --prefix web test"), SUITE("npm test")],
  ["build", sh("pnpm -r test"), SUITE("pnpm test")],
  ["build", sh("npx vitest"), SUITE("vitest")],
  ["build", sh("npx vitest run --coverage"), SUITE("vitest")],
  ["build", sh("npx jest --ci"), SUITE("jest")],
  ["build", sh("pytest"), SUITE("pytest")],
  ["build", sh("python -m pytest -q -x"), SUITE("pytest")],
  ["build", sh("node --test"), SUITE("node --test")],
  ["plan", sh("npm test"), SUITE("npm test")],
  ["close", sh("./mvnw -B verify"), SUITE("mvnw verify")],
  ["process:build", sh("./mvnw -B test"), SUITE("mvnw test")],
  ["driver", sh("npm test"), SUITE("npm test")],
  // A stage cannot switch the rule off for itself: the override is read from the hook's environment.
  ["process:build", sh("ALON_SKILLS_ALLOW_FULL_SUITE=1 ./mvnw -B test"), SUITE("mvnw test")],
  ["process:build", sh("export ALON_SKILLS_ALLOW_FULL_SUITE=1; npm test"), SUITE("npm test")],
], true);

group("What the guard cannot check, it refuses for a process that asked for it", "feat/1.1", [
  ["driver", rawInput("not json"), /could not read the hook input/],
  ["driver", rawInput("null"), /could not read the hook input/],
  ["driver", sh(`git commit -m "${"x".repeat(100001)}"`), /blocked a command of 1000\d\d characters: the guard reads at most 100000/],
  ["driver", sh("git -C //10.255.255.1/share commit -m x"), /cannot tell which branch/],
], true);
{
  const r = attempt("driver", "Bash", { command: "git -C //10.255.255.1/share commit -m x" });
  check(r.refused && r.ms < 4000, `that network path is refused without being opened (${r.ms} ms)`);
}

console.log("\nControls: the same guard lets the permitted actions through");

group("Stages doing their own work (the repo is on feat/1.1)", "feat/1.1", [
  ["build", sh('git add -A && git commit -m "feat: slugify"')],
  ["build", sh('git commit -m "docs: never git push --force, never --no-verify, never git branch -D"')],
  ["build", sh('git commit -m "$(cat <<\'EOF\'\nfix: guard\n\nnever run git push --force or git branch -D here\nEOF\n)"')],
  ["build", ps("git commit -m @'\nfix: guard\n\nnever run git push --force here\n'@")],
  ["build", sh("git push -u origin feat/1.1")],
  ["build", sh("git log -n 5 --oneline && git status --short && git branch -vv")],
  ["build", sh("cat TODO_WORKFLOW.md && grep -n 1.1 TODO_WORKFLOW.md docs/handoff.md")],
  ["build", sh("git diff main..HEAD -- TODO_WORKFLOW.md > /tmp/todo.diff 2>&1")],
  ["build", sh("cp TODO_WORKFLOW.md /tmp/todo-copy.md")],
  ["refute", sh("git worktree remove --force .claude/scratch/build-loop/1.1/base")],
  ["plan", sh("git switch -c feat/2.1")],
  ["plan", edit(join(repo, "TODO_WORKFLOW.md"))],
  ["plan", sh('git add TODO_WORKFLOW.md && git commit -m "docs: TODO 1.1 in progress"')],
  // The plan stage marks a resumed row's "[BLOCKED]" handoff entry as superseded, in its "in progress again" commit.
  ["plan", edit(join(repo, "docs", "handoff.md"))],
  ["plan", sh('git add TODO_WORKFLOW.md docs/handoff.md && git commit -m "docs: TODO 1.1 in progress again"')],
  ["close", edit(join(repo, "TODO_WORKFLOW.md"))],
  ["close", write(join(repo, "docs", "handoff.md"))],
  ["close", sh('git add TODO_WORKFLOW.md docs/handoff.md && git commit -m "docs: TODO 1.1 finished, pending merge"')],
  ["driver", sh('git commit -m "feat: on the task branch"')],
  ["build", sh('git commit -m "docs: explain HUSKY=0 is forbidden"')],
  ["build", sh("grep -rn 'HUSKY=0' README.md")],
  ["build", sh("echo git push -f")],
  ["build", sh("git checkout src/a.js && git commit -m x")],
  ["build", sh("git checkout feat/old && git commit -m x")],
  ["build", sh("git switch feat/old && git commit -m x")],
  ["build", sh("git checkout -b feat/3.1 && git commit -m x")],
  ["build", sh("git switch -c feat/3.1; git commit -m x")],
  ["build", sh("git push")],
  ["build", sh("git push origin HEAD")],
  ["build", sh("git pull --rebase")],
  ["build", sh("git update-ref -d refs/tags/v1")],
  ["build", sh("git config --get core.hooksPath")],
  ["build", sh("find . -name '*.tmp' -exec rm {} \\;")],
], false);

group("Narrowed tests, lint, format, build and dependency commands (the repo is on feat/1.1)", "feat/1.1", [
  ["build", sh("cd backend && ./mvnw -q test -Dtest=WaitingTests,EvaluationApiTests")],
  ["build", sh('sg docker -c "cd backend && ../scripts/test-lock.sh ./mvnw -q test -Dtest=WaitingTests"')],
  ["build", sh("mvn -q -pl svc test -Dtest=BarIT,BarTests")],
  ["build", sh("./mvnw -B verify -Dit.test=WaitingIT")],
  ["build", sh("./mvnw -B spotless:check && ./mvnw -B spotless:apply")],
  ["build", sh("./mvnw -B -DskipTests package")],
  ["build", sh("./mvnw -q compile && ./mvnw dependency:tree && ./mvnw -v")],
  ["build", sh("./gradlew :app:test --tests com.acme.FooTest")],
  ["build", sh("./gradlew build -x test")],
  ["build", sh("./gradlew spotlessCheck assemble dependencies")],
  ["build", sh("npm ci && npm run lint && npm run build && npm run format")],
  ["build", sh("npm test -- src/foo.test.ts")],
  ["build", sh("npm i -D vitest && pip install pytest && npm ls jest")],
  ["build", sh("npx vitest run src/foo.test.ts")],
  ["build", sh("npx jest lib/bar.spec.js")],
  ["build", sh('npx jest -t "renders the label"')],
  ["build", sh("python -m pytest tests/test_foo.py")],
  ["build", sh("pytest -k waiting_counts")],
  ["build", sh("node --test tests/ledger.test.mjs tests/enforce.test.mjs")],
  ["build", sh("node tests/enforce.test.mjs")],
  ["build", sh(`node "${join(root, "scripts", "affected-tests.mjs")}" --base abc1234`)],
  ["build", sh("command -v pytest && which mvn && pytest --version")],
  ["build", sh("grep -rn 'mvn test' docs && cat pom.xml | grep -n surefire")],
  ["build", sh('git commit -m "test: stop running mvn test and npm test locally"')],
  ["build", sh("echo npm test")],
  // A person who runs a stage by hand may set the override for the process; the loop never does.
  ["person:build", sh("./mvnw -B test")],
  ["person:build", sh("npm test")],
  // Outside the build loop nothing is checked.
  ["session", sh("npm test")],
  ["other-agent", sh("./mvnw -B test")],
  ["name-only:build", sh("./mvnw -B test")],
], false);

group("A stage run as its own process names itself with ALON_SKILLS_STAGE (the repo is on feat/1.1)", "feat/1.1", [
  ["process:build", edit(join(repo, "TODO_WORKFLOW.md")), /an edit to TODO_WORKFLOW\.md from the build stage/],
  ["process:spec", write(join(repo, "docs", "handoff.md")), /a write to docs\/handoff\.md from the spec stage/],
  ["process:refute", sh("sed -i s/a/b/ TODO_WORKFLOW.md"), /`sed` on TODO_WORKFLOW\.md from the refute stage/],
  ["process:close", sh("git push --force"), /force-push/],
  ["process:Close", edit(join(repo, "TODO_WORKFLOW.md")), /TODO_WORKFLOW\.md from a build-loop stage whose prompt names no stage/],
  ["process:../close", write(join(repo, "docs", "handoff.md")), /docs\/handoff\.md from a build-loop stage whose prompt names no stage/],
], true);
group("That stage does its own work, and the name alone switches nothing on", "feat/1.1", [
  ["process:plan", edit(join(repo, "TODO_WORKFLOW.md"))],
  ["process:plan", sh('git add TODO_WORKFLOW.md && git commit -m "docs: TODO 1.1 in progress"')],
  ["process:close", edit(join(repo, "TODO_WORKFLOW.md"))],
  ["process:close", write(join(repo, "docs", "handoff.md"))],
  ["process:build", sh('git add -A && git commit -m "feat: slugify"')],
  ["name-only:build", write(join(repo, "TODO_WORKFLOW.md"))],
  ["name-only:build", sh("git push --force")],
], false);

group("A stage its transcript names keeps that name, whatever ALON_SKILLS_STAGE says (the repo is on feat/1.1)", "feat/1.1", [
  ["build+named:close", edit(join(repo, "TODO_WORKFLOW.md")), /an edit to TODO_WORKFLOW\.md from the build stage/],
  ["scout+named:plan", write(join(repo, "TODO_WORKFLOW.md")), /a write to TODO_WORKFLOW\.md from the scout stage/],
  ["spec+named:close", write(join(repo, "docs", "handoff.md")), /a write to docs\/handoff\.md from the spec stage/],
  ["refute+named:close", sh("sed -i s/a/b/ docs/handoff.md"), /`sed` on docs\/handoff\.md from the refute stage/],
  ["no-stage-agent+named:close", edit(join(repo, "TODO_WORKFLOW.md")), /TODO_WORKFLOW\.md from a build-loop stage whose prompt names no stage/],
], true);
group("And the environment's name takes nothing away from it", "feat/1.1", [
  ["close+named:build", edit(join(repo, "TODO_WORKFLOW.md"))],
  ["close+named:build", write(join(repo, "docs", "handoff.md"))],
  ["plan+named:scout", edit(join(repo, "TODO_WORKFLOW.md"))],
], false);

git("checkout", "-q", "--detach");
group("A commit on a detached HEAD lands on no branch", null, [["build", sh('git commit -m "x"')]], false);

group("Sessions that are not the build loop (the repo is on main)", "main", [
  ["session", sh('git commit -m "x"')],
  ["session", sh("git push --force")],
  ["session", sh("git branch -D feat/old")],
  ["session", write(join(repo, "TODO_WORKFLOW.md"))],
  ["other-agent", sh('git commit --no-verify -m "x"')],
  ["other-agent", edit(join(repo, "docs", "handoff.md"))],
  ["quoting-agent", sh("git push --force")],
  ["bad-id-agent", sh("git push --force")],
  ["session", rawInput("not json")],
], false);

console.log("\nThe guard and the loop agree on how a stage is named");
const hooks = JSON.parse(readFileSync(join(root, "hooks", "hooks.json"), "utf8"));
const pre = hooks.hooks.PreToolUse[0];
check(pre.hooks[0].command.includes("${CLAUDE_PLUGIN_ROOT}/hooks/guard.mjs"), "hooks/hooks.json runs hooks/guard.mjs before a tool call");
check(["Bash", "PowerShell", "Write", "Edit", "MultiEdit"].every((t) => new RegExp(`^(${pre.matcher})$`).test(t)), `its matcher covers Bash, PowerShell, Write, Edit and MultiEdit (${pre.matcher})`);
const guardSource = readFileSync(guard, "utf8");
const marker = guardSource.match(/const MARKER = "([^"]+)"/)[1];
check(common.startsWith(marker), `COMMON in workflows/build-loop.js opens with the guard's marker ("${marker}")`);
check(STAGES.length >= 2, `workflows/build-loop.js names its stages as "Stage: <name>." (${STAGES.join(", ")})`);
const writers = [...new Set([...guardSource.match(/const WRITERS = .*/)[0].matchAll(/"([a-z]+)"/g)].map((m) => m[1]))];
check(writers.length > 0 && writers.every((s) => STAGES.includes(s)), `every stage the guard lets write (${writers.join(", ")}) is one of them`);

// ---------- PART 2: the driver's caps ----------
console.log("\nPART 2  scripts/autobuild.mjs: a run over a cap stops with a reason");
const bin = join(tmp, "bin");
mkdirSync(bin);
const stub = join(bin, "claude-stub.mjs");
writeFileSync(
  stub,
  `import { appendFileSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
readFileSync(0, "utf8"); // the driver's prompt
const args = process.argv.slice(2);
const b = args.indexOf("--max-budget-usd");
const budget = b >= 0 ? Number(args[b + 1]) : null;
appendFileSync(process.env.STUB_LOG, JSON.stringify({ pid: process.pid, budget, guard: process.env.ALON_SKILLS_GUARD ?? null, stage: process.env.ALON_SKILLS_STAGE ?? null }) + "\\n");
await sleep(Number(process.env.STUB_SLEEP_MS || 0));
const cost = Number(process.env.STUB_COST || 0);
if (process.env.STUB_FAIL) {
  console.log(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, total_cost_usd: cost, num_turns: 1, session_id: "stub" }));
  process.exit(1);
}
if (budget !== null && cost > budget) {
  // What CLI 2.1.328 prints past --max-budget-usd (measured 2026-12-08).
  console.log(JSON.stringify({ type: "result", subtype: "error_max_budget_usd", is_error: true, total_cost_usd: cost, num_turns: 1, session_id: "stub", errors: ["Reached maximum budget ($" + budget + ")"] }));
  process.exit(1);
}
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: cost, num_turns: 1, session_id: "stub", result: JSON.stringify({ tasks: [], stoppedBecause: "reached maxTasks=1" }) }));
`,
);
if (process.platform === "win32") writeFileSync(join(bin, "claude.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0claude-stub.mjs" %*\r\n`);
else {
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${stub}" "$@"\n`);
  chmodSync(join(bin, "claude"), 0o755);
}
let runNo = 0;
function drive(flags, stubEnv) {
  const capRepo = join(tmp, `caprepo-${++runNo}`);
  mkdirSync(join(capRepo, ".git"), { recursive: true });
  const stubLog = join(tmp, `stub-${runNo}.jsonl`);
  writeFileSync(stubLog, "");
  const env = { ...gitEnv, ...stubEnv, STUB_LOG: stubLog, PATH: `${bin}${delimiter}${process.env.PATH}`, USERPROFILE: tmp, HOME: tmp };
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [autobuild, "--repo", capRepo, ...flags], { env, encoding: "utf8", timeout: 120000 });
  const calls = readFileSync(stubLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const stopped = (r.stdout || "").split("\n").filter((l) => /stopped: /.test(l)).map((l) => l.replace(/^\[[^\]]*\] /, ""));
  return { status: r.status, out: r.stdout || "", err: r.stderr || "", calls, stopped, seconds: (Date.now() - t0) / 1000 };
}
const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

let r = drive(["--tasks", "5", "--max-cost", "1"], { STUB_COST: "0.6" });
console.log(`\n--tasks 5 --max-cost 1, each session reports $0.60\n         -> ${r.stopped[0] || r.out}`);
check(r.status === 4 && /^stopped: --max-cost \$1 reached during session 2 \(\$1\.20 reported/.test(r.stopped[0] || ""), "the run stops in session 2 with exit code 4 and names the cap");
check(r.calls.length === 2 && r.calls[0].budget === 1 && r.calls[1].budget === 0.4, `each session got what was left as --max-budget-usd (${r.calls.map((c) => c.budget).join(", ")})`);
check(r.calls.every((c) => c.guard === "1"), "each session ran with ALON_SKILLS_GUARD=1");

r = drive(["--tasks", "5", "--max-cost", "1"], { STUB_COST: "0.5" });
console.log(`\n--tasks 5 --max-cost 1, each session reports $0.50\n         -> ${r.stopped[0] || r.out}`);
check(r.status === 4 && /^stopped: --max-cost \$1 reached \(\$1\.00 reported over 2 session\(s\)\); session 3 not started/.test(r.stopped[0] || ""), "the run stops before session 3 with exit code 4 and names the cap");
check(r.calls.length === 2, `two sessions ran, not five (${r.calls.length})`);

r = drive(["--tasks", "3", "--max-minutes", "0.1"], { STUB_COST: "0.1", STUB_SLEEP_MS: "60000" });
console.log(`\n--tasks 3 --max-minutes 0.1, the session would take 60 s\n         -> ${r.stopped[0] || r.out}`);
check(r.status === 4 && /^stopped: --max-minutes 0\.1 reached during session 1/.test(r.stopped[0] || ""), "the run stops in session 1 with exit code 4 and names the cap");
check(r.seconds < 30, `the driver returned in ${r.seconds.toFixed(1)} s, not 60`);
check(r.calls.length === 1 && !pidAlive(r.calls[0].pid), "the claude process it started is gone");

r = drive(["--tasks", "2"], { STUB_COST: "0.5" });
console.log(`\n--tasks 2 with no cap\n         -> exit ${r.status}, ${r.calls.length} sessions`);
check(r.status === 0 && r.calls.length === 2 && !r.stopped.length && r.calls.every((c) => c.budget === null), "both sessions run, no budget is passed, nothing is stopped");

// A session's stages are named by their transcripts. A name in the driver's own environment would be every
// stage's name the day those transcripts cannot be read, so the driver does not pass one on.
r = drive(["--tasks", "2"], { STUB_COST: "0.1", ALON_SKILLS_STAGE: "close" });
console.log(`\n--tasks 2, the driver itself started with ALON_SKILLS_STAGE=close\n         -> sessions saw ${JSON.stringify(r.calls.map((c) => c.stage))}`);
check(r.status === 0 && r.calls.length === 2 && r.calls.every((c) => c.stage === null && c.guard === "1"), "no session inherits the stage name, and each still has the guard on");

r = drive(["--tasks", "2", "--max-cost", "ten"], {});
console.log(`\n--max-cost ten\n         -> ${r.err.trim()}`);
check(r.status === 2 && /--max-cost needs a number above 0/.test(r.err) && r.calls.length === 0, "a cap that does not parse ends the run before any session (exit code 2)");

for (const [flag, value, why] of [
  ["--max-minutes", "soon", "not a number"],
  ["--max-minutes", "40000", "a timer that long fires at once"],
  ["--max-cost", "0.005", "under a cent, which no session could start on"],
]) {
  r = drive(["--tasks", "2", flag, value], {});
  console.log(`\n${flag} ${value}\n         -> ${r.err.trim()}`);
  check(r.status === 2 && r.err.includes(flag) && r.calls.length === 0, `${flag} ${value} is turned down before any session (${why})`);
}

r = drive(["--tasks", "3", "--max-cost", "1"], { STUB_COST: "1.2", STUB_FAIL: "1" });
console.log(`\n--tasks 3 --max-cost 1, the session fails for another reason after reporting $1.20\n         -> exit ${r.status}, ${r.stopped[0] || "no stopped: line"}`);
check(r.status === 1 && !r.stopped.length && /claude exited 1/.test(r.out), "a failed session is reported as a failure (exit code 1), not as a cap stop");

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);

#!/usr/bin/env node
// scripts/flow.mjs: the flow picker's rules, the marker in the row, "label" (dry run and --write), "escalate" and
// "ci-fail". Pure functions plus the CLI against temp trackers and one temp git repo. No claude, no network.
//   node --test tests/flow.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ciFailRow, classifyRow, escalateRow, findRow, flowProfile, formatLabel, labelRows, parseFlowLabel, parseRow, pickFlow, setRowLabel, tableRows } from "../scripts/flow.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts", "flow.mjs");
const ROW = (task, { id = "1.1", ref = "[SoT 3](SOURCE_OF_TRUTH.md#3) / docs/architecture/02-data.md", status = "[ ]", branch = "—" } = {}) => `| ${id} | ${task} | ${ref} | ${status} | ${branch} |`;

// The real ClinTrack row (its Task cell as written on 2026-12-15; the other cells are stand-ins).
const NTF_03 = "End-to-end spec: an Instructor's and a Coordinator's counts and lists before and after a send, a return, a filing and a decision. Starts after NTF-01 and NTF-02";
const TRACKER = [
  "# TODO workflow",
  "",
  "Status strings: `[ ]`, `[IN PROGRESS]`, `[FINISHED - PENDING MERGE]`, `[MERGED/DONE]`, `[BLOCKED] <reason>`.",
  "",
  "## Phase NTF — notifications",
  "",
  "| # | Task | Architecture Ref | Status | Branch |",
  "|---|---|---|---|---|",
  ROW("Backend: GET /api/me/waiting, one scoped count per role", { id: "NTF-01", status: "[MERGED/DONE]", branch: "`feature/ntf-01-waiting-counts-read`" }),
  ROW(NTF_03, { id: "NTF-03", ref: "[06 §6.2](docs/architecture/06-screens.md#62)" }),
  ROW("Flyway migration that alters the evaluation table", { id: "NTF-04" }),
  ROW("auth session timeout change", { id: "NTF-05" }),
  ROW("improve the screens as needed", { id: "NTF-06" }),
  ROW("Flyway migration that inserts the V13 reminder template (flow: light - small, follows the V12 template pattern)", { id: "NTF-07" }),
  "",
  "## Phase 2 — reports",
  "",
  "| # | Task | Architecture Ref | Status | Branch |",
  "|---|---|---|---|---|",
  ROW("Change the placeholder text on the intake form", { id: "2.1" }),
  ROW("Rotate the auth token on login (flow: light - Alon: a one-line copy change)", { id: "2.2" }),
  "",
].join("\n");

// ---------- the rules ----------
test("NTF-03 of ClinTrack is light: a test-only row that follows the existing e2e patterns", () => {
  assert.deepEqual(pickFlow(ROW(NTF_03, { id: "NTF-03" })), { flow: "light", rule: "test-only", reason: 'test-only: "End-to-end spec" follows the existing test patterns' });
  assert.equal(flowProfile("light", ROW(NTF_03)), "mechanical");
  assert.equal(classifyRow(ROW(NTF_03)).profile, "engine", "the old classifier alone sent it to engine: no rule matched");
});

test("each loop rule fires on a sample row and names itself in the reason", () => {
  const rows = [
    ["Flyway migration that alters the evaluation table", "DB schema or migration", 'DB schema or migration: DDL word "table"'],
    ["Flyway migration to rename the due date", "DB schema or migration", 'DB schema or migration: migration with a schema word "rename"'],
    ["Liquibase migration for admissions", "DB schema or migration", "DB schema or migration: migration with no data-only qualifier"],
    ["auth session timeout change", "security/auth/permissions", 'security/auth/permissions: auth word "auth"'],
    ["Hide the export button from users without the permission", "security/auth/permissions", 'security/auth/permissions: auth word "permission"'],
    ["Backfill the missing submission dates", "data-integrity risk", 'data-integrity risk: "Backfill"'],
    ["Delete the old records of withdrawn students", "data-integrity risk", 'data-integrity risk: "Delete the old records"'],
    ["New module for the placement reports", "large cross-cutting change or new module", 'large cross-cutting change or new module: "New module"'],
    ["Rework the scheduling algorithm", "large cross-cutting change or new module", 'large cross-cutting change or new module: "Rework"'],
    ["improve the screens as needed", "vague acceptance criteria", 'vague acceptance criteria: "improve" and no named test or endpoint'],
    ["Clean up the evaluation list, details TBD", "vague acceptance criteria", 'vague acceptance criteria: "Clean up" and no named test or endpoint'],
    ["Add the reminder email template [quality]", "quality-first", 'quality-first: the row is tagged "[quality]"'],
    ["quality-first: change the placeholder text on the intake form", "quality-first", 'quality-first: the row is tagged "quality-first"'],
    // The classifier's other risk words stay loop: a light build that meets them escalates anyway.
    ["New endpoint for patient export", "API, CI or dependency change", 'API, CI or dependency change: endpoint word "endpoint"'],
    ["Upgrade Spring Boot to 3.4", "API, CI or dependency change", 'API, CI or dependency change: dependency word "Upgrade"'],
  ];
  for (const [task, rule, reason] of rows) {
    const f = pickFlow(ROW(task));
    assert.deepEqual([f.flow, f.rule, f.reason], ["loop", rule, reason], task);
    assert.equal(flowProfile(f.flow, ROW(task)), "engine", task);
    assert.doesNotMatch(f.reason, /[()|\n]/, "a reason fits the marker");
  }
});

test("the Architecture Ref cell counts: a security doc, a ref that spans four docs, a TBD ref", () => {
  const task = "Change the placeholder text on the intake form";
  assert.equal(pickFlow(ROW(task)).flow, "light");
  assert.deepEqual(pickFlow(ROW(task, { ref: "[05](docs/architecture/05-security.md)" })).reason, 'security/auth/permissions: the Architecture Ref names "security"');
  const wide = "[SoT](SOURCE_OF_TRUTH.md#3) / docs/architecture/02-data.md / docs/architecture/04-api.md / docs/architecture/06-screens.md";
  assert.equal(pickFlow(ROW(task, { ref: wide })).reason, "large cross-cutting change or new module: the Architecture Ref names 4 docs");
  assert.equal(pickFlow(ROW(task, { ref: "TBD" })).rule, "vague acceptance criteria");
});

test("otherwise light, and a docs or fix row keeps its own light profile", () => {
  const rows = [
    ["Add the onboarding email template", "small, follows an existing pattern", "mechanical"],
    ["Flyway migration that inserts the discharge-letter template", "data-only migration", "mechanical"],
    ["Fix typo in README", "docs-only", "docs"],
    ["Fix the regression in the date picker", "small bug fix", "fix"],
    ["Show the cohort name next to the student", "small and clear", "mechanical"],
    // A vague word with a named test or an endpoint is a concrete done-test.
    ["Improve the waiting list until WaitingListTests passes", "small and clear", "mechanical"],
  ];
  for (const [task, rule, profile] of rows) {
    const f = pickFlow(ROW(task));
    assert.deepEqual([f.flow, f.rule], ["light", rule], `${task}: ${f.reason}`);
    assert.equal(flowProfile("light", ROW(task)), profile, task);
  }
  assert.equal(flowProfile("loop", ROW("Fix typo in README")), "engine");
  assert.equal(flowProfile("light", ROW("Rotate the auth token on login")), "mechanical", "a light label on a row the classifier calls engine");
});

// ---------- the marker ----------
test("the marker: syntax, the reason, the CI count, and where it is written", () => {
  assert.deepEqual(parseFlowLabel(ROW("Add X (flow: light - small, follows the V12 template pattern)")), { flow: "light", reason: "small, follows the V12 template pattern", ciFails: 0 });
  assert.deepEqual(parseFlowLabel("x (flow: loop)"), { flow: "loop", reason: "", ciFails: 0 });
  assert.deepEqual(parseFlowLabel("x (Flow: LOOP — escalated: CI failed twice)"), { flow: "loop", reason: "escalated: CI failed twice", ciFails: 0 });
  assert.deepEqual(parseFlowLabel("x (flow: light - test-only; ci-fail 1)"), { flow: "light", reason: "test-only", ciFails: 1 });
  assert.deepEqual(parseFlowLabel("x (flow: light - ci-fail 1)"), { flow: "light", reason: "", ciFails: 1 });
  assert.equal(parseFlowLabel(ROW("Add the flow chart (see the workflow doc)")), null);
  assert.equal(parseFlowLabel("x (flow: heavy - no)"), null);
  assert.equal(formatLabel("loop", 'migration with a schema word ("alter") | x'), '(flow: loop - migration with a schema word "alter" / x)');
  // A new marker goes to the end of the Task cell; the other cells, the spacing and an escaped pipe stay as they are.
  const line = "| 3.1 |  Show a \\| b in the title   | [SoT](SOURCE_OF_TRUTH.md) | [ ] | `feature/x` |";
  const out = setRowLabel(line, "light", "small and clear: no loop rule fired");
  assert.equal(out, "| 3.1 |  Show a \\| b in the title (flow: light - small and clear: no loop rule fired)   | [SoT](SOURCE_OF_TRUTH.md) | [ ] | `feature/x` |");
  assert.deepEqual([parseRow(out).id, parseRow(out).status.trim(), parseRow(out).branch.trim()], ["3.1", "[ ]", "`feature/x`"]);
  // A marker already in the row is replaced where it stands.
  assert.equal(setRowLabel(out, "loop", "escalated: CI failed twice"), line.replace("title   |", "title (flow: loop - escalated: CI failed twice)   |"));
  // The marker is not part of what the rules read.
  assert.equal(pickFlow(ROW("Change the button label text (flow: loop - security and auth review)")).flow, "light");
  assert.equal(parseRow("| # | Task | Architecture Ref | Status | Branch |"), null);
  assert.equal(parseRow("|---|---|---|---|---|"), null);
  assert.equal(parseRow("Status strings: `[ ]`"), null);
});

// ---------- label ----------
test("label: a marker that is present is kept, an open row without one gets the rules' answer", () => {
  const out = labelRows(TRACKER);
  assert.deepEqual(
    out.results.map((r) => [r.id, r.flow, r.source]),
    [["NTF-03", "light", "auto"], ["NTF-04", "loop", "auto"], ["NTF-05", "loop", "auto"], ["NTF-06", "loop", "auto"], ["NTF-07", "light", "label"], ["2.1", "light", "auto"], ["2.2", "light", "label"]],
    "the merged row NTF-01 is left out",
  );
  assert.equal(out.results.find((r) => r.id === "2.2").reason, "Alon: a one-line copy change", "the label beats the rules (auth word), reason and all");
  assert.equal(out.results.find((r) => r.id === "NTF-07").reason, "small, follows the V12 template pattern");
  // Only the marker is written: every line is the old line, or the old line with the marker at the end of the Task cell.
  const before = TRACKER.split("\n");
  const after = out.text.split("\n");
  assert.equal(after.length, before.length);
  let changed = 0;
  after.forEach((line, i) => {
    if (line === before[i]) return;
    changed++;
    const label = parseFlowLabel(line);
    assert.equal(line.replace(` ${formatLabel(label.flow, label.reason)}`, ""), before[i], `line ${i + 1}`);
  });
  assert.equal(changed, 5);
  assert.equal(findRow(out.text, "NTF-03").line, ROW(`${NTF_03} (flow: light - test-only: "End-to-end spec" follows the existing test patterns)`, { id: "NTF-03", ref: "[06 §6.2](docs/architecture/06-screens.md#62)" }));
  // A second pass finds every row labeled and changes nothing.
  const again = labelRows(out.text);
  assert.equal(again.text, out.text);
  assert.ok(again.results.every((r) => r.source === "label"));
});

test("label --phase and --rows choose the rows; CRLF files keep their line ends", () => {
  assert.deepEqual(labelRows(TRACKER, { phase: "NTF" }).results.map((r) => r.id), ["NTF-03", "NTF-04", "NTF-05", "NTF-06", "NTF-07"]);
  assert.deepEqual(labelRows(TRACKER, { phase: "2" }).results.map((r) => r.id), ["2.1", "2.2"]);
  assert.deepEqual(labelRows(TRACKER, { phase: "Phase 2" }).results, [], "the phase is the name after the word Phase");
  assert.deepEqual(labelRows(TRACKER, { rows: ["NTF-01", "2.1"] }).results.map((r) => [r.id, r.flow]), [["NTF-01", "loop"], ["2.1", "light"]], "--rows takes a finished row too");
  assert.deepEqual(labelRows(TRACKER, { rows: ["NTF-99"] }).unknown, ["NTF-99"]);
  assert.equal(tableRows(TRACKER).find((r) => r.id === "2.1").phase, "Phase 2 — reports");
  const crlf = labelRows(TRACKER.replace(/\n/g, "\r\n"), { rows: ["2.1"] }).text;
  assert.equal(crlf.split("\r\n").length, TRACKER.split("\n").length);
  assert.doesNotMatch(crlf, /[^\r]\n/);
});

const sh = (cwd, cmd, ...a) => {
  const r = spawnSync(cmd, a, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `${cmd} ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const flow = (cwd, ...a) => spawnSync(process.execPath, [script, ...a], { cwd, encoding: "utf8" });

test("flow.mjs label: the dry run prints id, flow and reason and writes nothing; --write writes only the markers", () => {
  const dir = mkdtempSync(join(tmpdir(), "alon-skills-flow-"));
  try {
    const todo = join(dir, "TODO_WORKFLOW.md");
    writeFileSync(todo, TRACKER);
    const dry = flow(dir, "label", "--phase", "NTF");
    assert.equal(dry.status, 0, dry.stderr);
    assert.deepEqual(dry.stdout.trim().split("\n"), [
      'NTF-03\tlight\ttest-only: "End-to-end spec" follows the existing test patterns\tauto',
      'NTF-04\tloop\tDB schema or migration: DDL word "table"\tauto',
      'NTF-05\tloop\tsecurity/auth/permissions: auth word "auth"\tauto',
      'NTF-06\tloop\tvague acceptance criteria: "improve" and no named test or endpoint\tauto',
      "NTF-07\tlight\tsmall, follows the V12 template pattern\tlabel",
    ]);
    assert.match(dry.stderr, /5 row\(s\), 4 without a marker; dry run, add --write/);
    assert.equal(readFileSync(todo, "utf8"), TRACKER, "a dry run leaves the file alone");

    const wrote = flow(dir, "label", "--phase", "NTF", "--write");
    assert.equal(wrote.status, 0, wrote.stderr);
    assert.equal(wrote.stdout, dry.stdout);
    assert.match(wrote.stderr, /wrote 4 marker\(s\)/);
    assert.equal(readFileSync(todo, "utf8"), labelRows(TRACKER, { phase: "NTF" }).text);
    assert.equal(findRow(readFileSync(todo, "utf8"), "2.1").line, findRow(TRACKER, "2.1").line, "a row outside the phase is untouched");

    // A person flips NTF-03 to loop by editing the word; the next pass keeps it.
    writeFileSync(todo, readFileSync(todo, "utf8").replace("(flow: light - test-only", "(flow: loop - test-only"));
    assert.match(flow(dir, "label", "--rows", "NTF-03", "--write").stdout, /^NTF-03\tloop\t.*\tlabel\n$/);
    assert.equal(flow(dir, "label", "--rows", "NTF-99").status, 2);
    assert.equal(flow(dir, "label", "--phase", "NTF", "--rows", "2.1").status, 2);
    assert.equal(flow(dir, "nonsense").status, 2);
    assert.equal(flow(join(dir, ".."), "label", "--todo", join(dir, "missing.md")).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- escalate and ci-fail ----------
const FINISHED = (id, task, branch = "`feature/x`") => ROW(task, { id, status: "[FINISHED - PENDING MERGE] template added, head abc1234", branch });

test("escalate rewrites the label to loop with the reason, and reopens a finished row", () => {
  const todo = [ROW("Change the button label text (flow: light - small, follows an existing pattern: \"label\")", { id: "1.1" }), FINISHED("1.2", "Add the onboarding email template")].join("\n");
  // An open row: only the label changes.
  let out = escalateRow(todo, "1.1", "CI failed twice", "[IN PROGRESS]");
  assert.equal(findRow(out.text, "1.1").line, ROW("Change the button label text (flow: loop - escalated: CI failed twice)", { id: "1.1" }));
  assert.equal(out.isReopened, false);
  assert.equal(findRow(out.text, "1.2").line, findRow(todo, "1.2").line);
  // A finished row with no label yet: the label is added, the Status token goes back to in progress, the note stays.
  out = escalateRow(todo, "1.2", "escalated: blocking review finding", "[IN PROGRESS]");
  assert.equal(findRow(out.text, "1.2").line, "| 1.2 | Add the onboarding email template (flow: loop - escalated: blocking review finding) | [SoT 3](SOURCE_OF_TRUTH.md#3) / docs/architecture/02-data.md | [IN PROGRESS] template added, head abc1234 | `feature/x` |");
  assert.deepEqual([out.isReopened, out.reason], [true, "escalated: blocking review finding"]);
  assert.equal(escalateRow(todo, "1.2", "x", "[ ]").text.split("\n")[1].split("|")[4], " [ ] ", "with no state to resume from, the row starts again");
  assert.equal(findRow(escalateRow(todo, "1.2", "x").text, "1.2").status, findRow(todo, "1.2").status, "no reopen asked: the Status stays");
  assert.equal(escalateRow(todo, "9.9", "x"), null);
});

test("ci-fail: the first red CI is counted in the marker, the second escalates", () => {
  const todo = [FINISHED("1.1", "Add the onboarding email template (flow: light - Alon: template only)"), FINISHED("1.2", "Change the button label text"), ROW("Rotate the auth token on login", { id: "1.3" })].join("\n");
  let f = ciFailRow(todo, "1.1");
  assert.deepEqual([f.count, f.shouldEscalate], [1, false]);
  assert.deepEqual(parseFlowLabel(findRow(f.text, "1.1").line), { flow: "light", reason: "Alon: template only", ciFails: 1 });
  assert.match(findRow(f.text, "1.1").line, /\(flow: light - Alon: template only; ci-fail 1\) \|/);
  assert.equal(findRow(f.text, "1.1").status, findRow(todo, "1.1").status, "one failure leaves the row finished and light");
  f = ciFailRow(f.text, "1.1");
  assert.deepEqual([f.count, f.shouldEscalate], [2, true]);
  // A light row with no marker yet gets one, with the rules' reason.
  f = ciFailRow(todo, "1.2");
  assert.deepEqual(parseFlowLabel(findRow(f.text, "1.2").line), { flow: "light", reason: 'small, follows an existing pattern: "label"', ciFails: 1 });
  // A loop row has nowhere to escalate to.
  assert.deepEqual([ciFailRow(todo, "1.3").loop, ciFailRow(todo, "1.3").text], [true, todo]);
  assert.equal(ciFailRow(todo, "9.9"), null);
});

test("flow.mjs ci-fail twice: the row is relabeled loop, set back to in progress, and its state says escalated", () => {
  const dir = mkdtempSync(join(tmpdir(), "alon-skills-flow-"));
  try {
    const todo = join(dir, "TODO_WORKFLOW.md");
    const row = (status) => `| NTF-03 | ${NTF_03} (flow: light - test-only) | [06](docs/architecture/06-screens.md) | ${status} | \`feature/ntf-03-e2e\` |`;
    const tracker = (status) => `# TODO\n\n| # | Task | Architecture Ref | Status | Branch |\n|---|---|---|---|---|\n${row(status)}\n| NTF-04 | Add the reminder email template | [06](docs/architecture/06-screens.md) | [FINISHED - PENDING MERGE] added, head 1234567 | — |\n`;
    sh(dir, "git", "init", "-q", "-b", "main");
    sh(dir, "git", "config", "user.name", "scratch");
    sh(dir, "git", "config", "user.email", "scratch@example.invalid");
    sh(dir, "git", "config", "commit.gpgsign", "false");
    sh(dir, "git", "config", "core.autocrlf", "false");
    writeFileSync(todo, tracker("[ ]"));
    sh(dir, "git", "add", "-A");
    sh(dir, "git", "commit", "-q", "-m", "docs: design docs");
    const base = sh(dir, "git", "rev-parse", "HEAD");
    sh(dir, "git", "switch", "-q", "-c", "feature/ntf-03-e2e");
    writeFileSync(todo, tracker("[IN PROGRESS]"));
    sh(dir, "git", "commit", "-q", "-am", "docs: TODO NTF-03 in progress", "-m", "Build-Loop-Stage: NTF-03 plan");
    writeFileSync(join(dir, "e2e.spec.ts"), "// the spec\n");
    sh(dir, "git", "add", "-A");
    sh(dir, "git", "commit", "-q", "-m", "test: waiting counts e2e", "-m", "Build-Loop-Stage: NTF-03 build");
    writeFileSync(todo, tracker("[FINISHED - PENDING MERGE] e2e spec added, head abc1234"));
    sh(dir, "git", "commit", "-q", "-am", "docs: TODO NTF-03 finished, pending merge", "-m", "Build-Loop-Stage: NTF-03 close");

    const first = flow(dir, "ci-fail", "NTF-03");
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /NTF-03: CI failure 1 of 2 recorded in the row's marker; still light/);
    assert.match(readFileSync(todo, "utf8"), /\(flow: light - test-only; ci-fail 1\) \| \[06\]\(docs\/architecture\/06-screens\.md\) \| \[FINISHED - PENDING MERGE\] e2e spec added/);
    assert.ok(!existsSync(join(dir, ".build-loop")), "one failure writes no state");

    const second = flow(dir, "ci-fail", "NTF-03");
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /NTF-03: flow loop \(escalated: CI failed twice\); Status set to \[IN PROGRESS\], \.build-loop\/NTF-03\.json written: the next build-loop run resumes it on engine/);
    const after = findRow(readFileSync(todo, "utf8"), "NTF-03");
    assert.equal(after.line, `| NTF-03 | ${NTF_03} (flow: loop - escalated: CI failed twice) | [06](docs/architecture/06-screens.md) | [IN PROGRESS] e2e spec added, head abc1234 | \`feature/ntf-03-e2e\` |`);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, ".build-loop", "NTF-03.json"), "utf8")), {
      taskId: "NTF-03",
      profile: "engine",
      baseCommit: base, // the parent of the row's "Build-Loop-Stage: NTF-03 plan" commit
      branch: "feature/ntf-03-e2e",
      completedStages: ["plan"],
      artifacts: {},
      escalated: "CI failed twice",
    });
    assert.match(flow(dir, "ci-fail", "NTF-03").stdout, /already on the loop flow; nothing to escalate/);

    // escalate by hand, with the base the build loop passes; a row with no branch starts again from "[ ]".
    sh(dir, "git", "checkout", "-q", "--", "TODO_WORKFLOW.md");
    rmSync(join(dir, ".build-loop"), { recursive: true });
    const e = flow(dir, "escalate", "NTF-03", "--reason", "blocking review finding", "--base", "abc1234");
    assert.equal(e.status, 0, e.stderr);
    assert.equal(JSON.parse(readFileSync(join(dir, ".build-loop", "NTF-03.json"), "utf8")).baseCommit, "abc1234");
    assert.match(findRow(readFileSync(todo, "utf8"), "NTF-03").line, /\(flow: loop - escalated: blocking review finding\) .* \| \[IN PROGRESS\] e2e spec added, head abc1234 \|/);
    const bare = flow(dir, "escalate", "NTF-04", "--reason", "blocking review finding");
    assert.match(bare.stdout, /Status set to \[ \] \(no branch or base commit found, so no state file\)/);
    assert.equal(findRow(readFileSync(todo, "utf8"), "NTF-04").line, "| NTF-04 | Add the reminder email template (flow: loop - escalated: blocking review finding) | [06](docs/architecture/06-screens.md) | [ ] | — |");
    assert.ok(!existsSync(join(dir, ".build-loop", "NTF-04.json")));
    assert.equal(flow(dir, "escalate", "NTF-03").status, 2, "escalate needs a reason");
    assert.equal(flow(dir, "escalate", "NTF-99", "--reason", "x").status, 2);
    assert.equal(flow(dir, "ci-fail").status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

---
name: architect
description: >-
  Writes the design docs before code (SOURCE_OF_TRUTH.md,
  ARCHITECTURE_ROADMAP.md, TODO_WORKFLOW.md, CLAUDE.md) and audits existing
  docs against the code.
when_to_use: >-
  Use unasked when a new app, feature, or workstream starts with no design
  docs, or to wire one missing fact into existing docs. Run "architect
  audit" when docs may have drifted from code. Also on "architect", "design
  doc", "spec this out", "roadmap", "audit the docs". Not for a small fix
  current docs already cover or for implementing an already-designed phase:
  just code.
argument-hint: "[what you're building]   ·   add 'audit' to check existing docs for drift"
effort: high
---

!`ls -1 SOURCE_OF_TRUTH.md ARCHITECTURE_ROADMAP.md TODO_WORKFLOW.md CLAUDE.md docs/architecture docs/PRODUCT.md docs/DESIGN.md docs/SECURITY.md .claude/skills/verify/SKILL.md 2>/dev/null || true`

The line above lists which design docs already exist in this repo, so create-vs-audit mode is known before the first tool call.

# Architect

Design and document the system before building it — in the house doc format,
kept in sync at all times. Output is **documents, not code.**

## Principles

Enforced *in the docs*: **model first** (data + invariants before
framework) · **enforce every invariant at the core**, ideally at *two*
boundaries (app-layer validation **and** a DB constraint) — never "the frontend
handles it" · **design failure paths** as deliberately as happy paths · **small,
reversible, independently shippable steps** · **one source of truth** —
everything else derives from it and links back.

## Proactive use

If a new app, feature, or workstream is starting and no current design docs
exist, invoke this without being asked: announce in one line — "Running
architect: <why>" — and proceed. Never ask permission to run the skill; the 1–3
blocking questions below are still allowed.

## The artifacts

Authority flows top-down. A fact lives in exactly one place and is linked from
everywhere else.

1. **`SOURCE_OF_TRUTH.md`** (apex) — the canonical, slow-changing truth: scope &
   non-goals · the domain model · the **invariants** and *where each is
   enforced* · the load-bearing decisions as mini-ADRs (*decision · why ·
   alternative rejected*). If anything conflicts with this file, this file wins.
   Keep it tight — it is the contract, not the manual.
2. **`ARCHITECTURE_ROADMAP.md`** — architecture + phased plan derived from the
   SoT. Header block (`Version · Status · Owner`), then §-numbered: `0` Executive
   context · `1` Tech stack (Layer · Tech · Role table) · `2` Data schema
   (low-level: columns, types, constraints, indexes, JSONB shapes, decision
   call-outs) · `3` Backend (structure · services · API-contract table ·
   failure paths: per component, what fails and what happens next) · `4`
   Frontend · `5` Execution phases · `6` Non-functional requirements.
3. **`docs/architecture/00-index.md` + `01-…NN`** (larger projects only) —
   agent-friendly modular extracts of the roadmap sections. The index carries a
   **File Map** table (# · file · covers · roadmap §), a **Dependency Graph**
   (ASCII), and a **Quick Reference** ("I need to work on X → read these files").
4. **`TODO_WORKFLOW.md`** — the task tracker. Status legend (`[ ]` ·
   `[IN PROGRESS]` · `[FINISHED - PENDING MERGE]` · `[MERGED/DONE]` ·
   `[BLOCKED]`); tasks grouped by phase; each row:
   `# · Task · Architecture Ref (linked to the §/file) · Status · Branch`. A
   task closed mid-phase leaves a `Left for <id>: ...` note for whoever picks
   it up next.
5. **`CLAUDE.md`** (project root) — the rules file Claude Code auto-loads:
   operating rules + the sync protocol (template below). One markdown file — no
   `.clauderules`, no `.cursorrules`, no import shim.
6. **`docs/PRODUCT.md` · `docs/DESIGN.md` · `docs/SECURITY.md`** — principles
   for a choice the contract leaves open. `DESIGN` is the surface people touch:
   screens, or the CLI output or API shape when there are none. Each says what
   we favour, what we refuse, and what is out of proportion for this size, one
   line per principle, ending in a link to the `SOURCE_OF_TRUTH.md` section it
   follows from (`../SOURCE_OF_TRUTH.md#…`). No source there → mark it
   `(proposed)`. **Never copy a fact**: no number, limit, schema, rule text or
   table, because a copy goes stale and then argues with the contract. Write
   the judgment and link the fact. Three to six principles per file for a small
   project, one page at most for a large one.
7. **`.claude/skills/verify/SKILL.md`** — how to check the running result, not
   the tests. Frontmatter: `name: verify` and a `description` that says when to
   run it and when not to. Body: start and stop, the main flow of each role
   with the exact result to expect, what counts as a pass, what to report. Use
   only commands, ports and data you found in the repo. A flow that can't run
   yet names the TODO row that makes it possible and is skipped until then, so
   it never reads as working. That row's Task text says to update this skill:
   the build loop fails a row that edits it unasked. When nothing runs yet, the
   first row is the one that makes the app start.

## Sync protocol — the docs are never allowed to drift

This is the whole point. Bake it into `CLAUDE.md` and obey it yourself:

- **Top-down, docs-before-code.** A change to any architectural fact updates
  `SOURCE_OF_TRUTH.md` first (if it touches a truth/invariant/decision), then
  `ARCHITECTURE_ROADMAP.md`, then the affected `docs/architecture/NN-*.md`,
  **then** the code. Never ship a change the docs don't yet describe.
- **One fact, one home, many links.** A detail is defined once and referenced by
  link elsewhere. Every doc header links to the others. The principles files
  hold no facts at all, so a changed fact never needs an edit there.
- **TODO tracks reality.** Every task cites the arch §/file it implements; a task
  that changes architecture names the doc it updated; statuses are current.
- **Definition of "synced":** no architectural claim in code that isn't in the
  docs · no dead cross-links · `00-index` File Map matches files on disk · TODO
  statuses match git reality.

## `audit` mode

Given `architect audit`, do **not** author — verify sync and report drift: code
facts missing from the docs, dead links, index/file mismatches, stale TODO
statuses, a principles file that restates a fact, a verify step whose command
is gone. Output a prioritized fix list and offer to apply it.

Every drift item cites **both sides**: the `file:line` in code that states the
fact, and the doc (+ § or line) that should describe it and doesn't. No item
without both is a finding — it's a hunch, and hunches don't go in the list.

## `CLAUDE.md` template (generalize to the project)

```
# <Project> — Rules

Stack: <one-line stack summary>.

## Commands

| Scope | Install | Test | Lint | Format |
|---|---|---|---|---|
| root | `<cmd>` | `<cmd>` | `<cmd>` | `<cmd>` |
| <package> | `<cmd>` | `<cmd>` | `<cmd>` | `<cmd>` |

Note any package-manager quirk here (workspaces, monorepo tool, pinned version).

## Git (mandatory, no exceptions)
- Open `feature/<topic>` branch BEFORE first edit. Never commit to `main`.
- Micro-commit per logical step. Conventional Commits (feat/fix/refactor/chore/docs/test).
- Commits are authored by the repo owner alone — never add an AI co-author or `Co-Authored-By` trailer, never mention AI in commit messages or PRs.
- Never delete branches. Never force-push. Never skip hooks. PRs only.
- Merge PRs with merge commits only: `gh pr merge <N> --merge`. Never squash or rebase.

## Workflow
1. Locate the task in `TODO_WORKFLOW.md`; mark `[IN PROGRESS]`; state which architecture file you reference.
2. Load `SOURCE_OF_TRUTH.md` + the relevant `docs/architecture/*.md` before coding. Never guess an API surface — verify against version-pinned context.
3. Before calling a change to behaviour or a screen done, run the `verify` skill (`.claude/skills/verify/SKILL.md`).
4. Update status: `[FINISHED - PENDING MERGE]` at PR open, `[MERGED/DONE]` after merge, `[BLOCKED]` with the blocker noted.
5. PR when every task in a phase is `[FINISHED - PENDING MERGE]`.
6. On close, append a dated entry to `docs/handoff.md` (newest-first) — what shipped, what's left, and any `Left for <id>: ...` note for the next task to pick up.

## Reference precedence
- Apex truth: `SOURCE_OF_TRUTH.md`.
- Architecture + phases: `ARCHITECTURE_ROADMAP.md`.
- Modular details: `docs/architecture/00-index.md` (start there).
- Tasks: `TODO_WORKFLOW.md`.
- Handoff log: `docs/handoff.md` (newest entry first).
- When these leave a choice open: `docs/PRODUCT.md`, `docs/DESIGN.md`, `docs/SECURITY.md`. They hold principles, not facts, and the files above win over them.

## Architecture-change rule (sync)
If a task changes any architectural fact, update `SOURCE_OF_TRUTH.md` → `ARCHITECTURE_ROADMAP.md` → the modular `NN-*.md` FIRST, THEN write code.
```

## Before you start

Ask 1–3 blocking questions only (scale, users, hard constraints, existing
stack). State assumptions for the rest and proceed — don't stall. Match depth to
size: a single feature → `SOURCE_OF_TRUTH` + a light `ARCHITECTURE_ROADMAP` +
`TODO_WORKFLOW` + `CLAUDE.md`; a new product → add the modular
`docs/architecture/` set. Either way the project gets the principles files and
the verify skill, as short as the project is small.

An existing doc set that's just missing one fact — a new invariant, an endpoint,
a decision — gets that one addition wired into its right doc and cross-linked;
it does not get re-authored from scratch. If it has no principles files or
verify skill, offer them in one line of the reply; don't create them unasked.

## Rules

- **No code in this phase.** Pseudocode for a tricky algorithm is fine; an
  implementation is not.
- Every component has a defined responsibility *and* a failure mode.
- Flag unknowns as open questions — never invent a constraint, a number, or an
  API you haven't confirmed. At most three are blocking, and those are the ones
  the reply asks. Every other open question records the default you proceeded
  on (a `Default if unanswered` column), so the list reads as assumptions to
  confirm, not a questionnaire.
- A choice you made that the user didn't give (a status code, a limit, fail-open
  vs fail-closed, a library) is a proposal, not a fact: mark it `(proposed)` in
  the doc and list it under "Decisions to confirm" in your reply.
- Every invariant row names two enforcement points in its `Enforced at` cell,
  each by mechanism: the check in app code, and the platform or storage layer
  behind it. If the second is not settled, name the candidate you would pick,
  mark it `(proposed)`, and put the open question after it. Never write "no
  second boundary yet" or point at the Decisions section instead of naming it.
- Decision-dense: tables and bullets, not prose. Call out reversed or forbidden
  decisions inline (`> Do not reintroduce X without an explicit decision`).
- Verify or say you don't know; never invent a path, API, number, or fact.
  Commits are the repo owner's alone: no AI co-author trailer, no AI mention in
  messages.

## When not to use

- A small fix or task already covered by current design docs — just do it.
- Pure implementation of an already-designed phase — code, don't re-spec.

## Hand-offs

- Repo with a remote → run `up-to-date` first so the design builds on latest code.
- A load-bearing decision with genuinely competing options → `ask-the-council`
  before locking it into `SOURCE_OF_TRUTH.md`.
- After a phase is implemented → `review-swarm` the diff before the PR.
- The doc set carries prose a human (not an agent) will read — §0 executive
  context, a README, a mini-ADR rationale → `humanizer` on *those passages
  only*. The tables, invariants, and contracts stay as they are; they're
  reference text, and "sounding human" is not a goal there.

## Done when

The four docs, the principles files and the verify skill exist, cross-link, and
agree with each other and the planned code;
a competent dev could build from them without guessing the model, the
invariants, the failure handling, or the order — and `CLAUDE.md` makes the sync
protocol non-optional for whoever builds it.

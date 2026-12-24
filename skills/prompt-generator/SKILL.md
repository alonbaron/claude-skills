---
name: prompt-generator
description: >-
  Turns a rough ask into a grounded, token-efficient prompt for another agent
  or LLM, with testable done criteria and agent-discipline rules for
  coding-agent hand-offs.
when_to_use: >-
  Use unasked when the user hands over a prompt, a task spec, or a "have it
  do X" meant for another agent or LLM. Also on "write a prompt", "improve
  this prompt", "prompt for an agent". Not for text a human will read (docs,
  messages, specs for people): just write it. Not for work you'll do
  yourself this session: just do it.
argument-hint: "[task, or a rough prompt to refine]"
---

# Prompt Generator

Produce the prompt the user should have written. A good prompt is precise,
grounded, and short — every token earns its place. You output a *prompt*, not
an essay about prompting.

## Proactive use

If the user hands over text another agent or LLM will run — a rough prompt, a
task spec, a "have it do X" — invoke this without being asked: announce in one
line ("Tightening this into a rigorous prompt") and proceed. Never ask
permission to run the skill.

## Draft it

Read the intent: what outcome does the user actually want, and who runs the
prompt — a coding agent, a chat model, a one-shot task? Ask only if blocked —
at most 1–2 questions, and only when a missing fact would change the prompt's
structure; otherwise proceed and list assumptions in one line. Pick sections
from the menu below, only what the task needs — a one-shot classifier doesn't
need "When blocked." Before you output, check the draft against Done When and
cut anything that doesn't change the model's behavior.

## Light mode

Full mode is the default. Use light mode when the user asks for "light", or
when the task is a mechanical or docs row: a template, a form, seed or
reference data (a migration counts only when it is data-only: inserts, seeds,
templates, lookup rows), copy or wording, config values, small UI text, or
docs only. Any risk word sends it back to full mode: DDL or schema change
(create/alter/drop table, add/drop/rename column, index, constraint), auth,
login, session, cookie, token, secret, password, credential, permission or
role, crypto, security, CORS, an endpoint/route/API contract, CI or
workflows, a dependency or stack upgrade. A bare "migration" with no
data-only qualifier, or a task you cannot place, gets full mode.

A light prompt is the template below, filled in, under about 40 lines. Fill
every `{{slot}}` from verified facts; drop a line only when its slot does not
apply. No Section menu, no extra rules. Goal and Proof come first because the
agent plans from them: Goal is the result someone will see, not the edit, and
Proof is a check of that result, since affected tests and CI can be green while
it is missing. If the ask gives no way to check, name what must be seen and let
the agent find the command; never invent one.

```text
Task {{task id}}: {{the row or ask, verbatim}}
Goal: {{what is true, and for whom, when this works}}
Proof: {{the check that shows the goal, and what it must show}}. If the repo has .claude/skills/verify/SKILL.md, use its steps. If the check can't run here, report it as unverified; never claim it passed.

Repo {{path}}, branch {{branch}} (create it from main if missing; never commit to main).
Read only: {{files to touch}}; {{doc sections the row names}}; whatever the proof needs. Check each path exists before editing.

Escalate before editing: read the files first. If the task needs a DDL/schema change, auth/session/token/secret/permission/crypto code, an endpoint or API contract change, a CI/workflow change or a dependency upgrade, stop without editing anything and report "escalate: <one-line reason>".

Choose your own steps, within these limits:
- Change: the least code that meets the goal; add or update a test when behavior changes.
- Tests: affected only. Run node {{alon-skills plugin root}}/scripts/affected-tests.mjs --base origin/main. Exit 0: run the printed commands and no other test. Exit 3 or 4: run no tests and say so. Never run the full suite; CI is the gate.
- Lint: {{lint command}}.
- Commits: small, Conventional Commits. Author {{owner}} only: no Co-Authored-By or credit line, no AI mention.
- PR: push the branch and open one. Do not merge; merges are merge commits only (gh pr merge <N> --merge), done later.
- TODO_WORKFLOW.md: a one-line note on the row (status + PR number). No handoff essay, no reusable-patterns write-up.

Report: PR URL, what the proof showed, commits, tests run with results, anything skipped or unverified.
Done when: the proof passed or is reported as unverified, the PR is open and CI is green. Stop there.
```

When the repo has no alon-skills plugin, the Tests line becomes "run the
narrowest test command that covers the changed files; if none does, run no
tests and say so (CI runs the full suite)".

## Section menu (use what the task needs)

- **Role** — who the model is and its single objective.
- **Context / Inputs** — what it's given; mark placeholders as `{{like_this}}`.
- **Ground truth** — the paths, versions, commands, and names you have actually
  verified, stated as facts the agent must check rather than invent, with an
  explicit "correct me if any of these is wrong". A coding-agent prompt without
  this section is where hallucinated file paths come from.
- **Rules** — the grounding + efficiency rules below, plus task-specific ones.
- **Steps** — ordered, only if the task is genuinely multi-step.
- **Output format** — exact shape; lead with the answer.
- **When blocked** — what to do on ambiguity or missing data.
- **Agent discipline** — required whenever the prompt drives a coding or tool
  agent, as its own section; it is not one of the optional picks. Fill every
  slot of the Agent discipline block below.
- **Done when** — testable success criteria.

## Rules every generated prompt must carry

**Grounding (no hallucination):**
- Use only what's given or verifiably checked. Never invent file paths, APIs,
  function names, numbers, or citations.
- Unknown? Say "I don't know" or state the assumption — don't fill the gap with
  a plausible guess.
- Separate fact from inference. Claims that need checking are flagged, not
  asserted.

**Efficiency (no tokenmaxing):**
- In the final answer, lead with the answer: no preamble, no restating the
  question, no "great question", no summary of what you're about to do. This
  governs the final answer only; brief progress notes during long tool work
  are fine.
- Fit the length to the task and the reader — say who reads the output and
  what they need from it, instead of a numeric word cap. Don't fill space.
- No hedging filler. One clear recommendation beats five caveated options.

**Agent discipline (required section when the prompt drives a coding/tool agent):**
The generated prompt carries this block as its own section, one line per slot,
each written for the task at hand. A missing slot is a defect, even when
another section seems to cover it.
- **Read first:** read a file before editing it; verify a path or symbol
  exists before referencing it.
- **Scope:** small, reversible changes; no refactor or cleanup that wasn't
  asked for.
- **When blocked:** work through ordinary obstacles yourself (a failing
  command, a missing file you can find). When blocked, or when the problem
  can't be reproduced, stop and report instead of guessing. Ask when the
  choice is the user's to make or the ambiguity would change the result.
- **Report:** what was verified and what was not; a step that failed or was
  skipped is said plainly.
- **Commits:** the user's alone — author = the user; never add an AI
  co-author or `Co-Authored-By`/credit line, and don't mention AI in commit
  messages. If the agent must not commit at all, this slot says so.

## When not to use

- Text a human will read (docs, messages, specs for people) — that's writing,
  not prompting; just write it.
- Work you'll do yourself in this session — just do it; don't write yourself a
  prompt.

## Hand-offs

- The prompt drives a coding agent onto a repo → bake "run `up-to-date` first"
  into its steps.
- The task behind the prompt is a whole build → suggest `architect` for the
  design docs instead of one mega-prompt.

## Output

The prompt in a fenced block, ready to paste. Then at most three lines: what you
assumed, what to tweak, and (if relevant) which rule you emphasized and why. No
lecture on prompt engineering.

## Done when

The prompt is self-contained, has a testable definition of done, carries the
grounding + efficiency rules (and, for a coding or tool agent, the Agent
discipline section with every slot filled), and contains nothing that doesn't
change the output. If your notes are longer than the prompt, cut the notes.
A light-mode prompt is done when every slot of its template is filled or
dropped on purpose and it stays under about 40 lines.

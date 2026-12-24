#!/usr/bin/env node
// Every skills/*/SKILL.md is well formed: frontmatter, listing length, quoted upstream refs, and a folder that matches
// its name. Reads files and runs the listing-length script; no claude, no network.
//   node --test tests/skills-health.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const skills = readdirSync(join(root, "skills")).sort();
const fileOf = (skill) => join(root, "skills", skill, "SKILL.md");
const read = (skill) => readFileSync(fileOf(skill), "utf8").replace(/\r\n/g, "\n");
const limit = { timeout: 1000 };

// Parses the YAML that skill frontmatter uses: top-level keys holding a plain, quoted or block scalar. It throws on
// anything else, so a new shape (a list, a nested map) needs a line here rather than passing unread.
function parseFrontmatter(text) {
  const block = text.match(/^---\n([\s\S]*?\n)---\n/);
  if (!block) throw new Error("no frontmatter between --- lines at the top of the file");
  const out = {};
  let blockKey = null;
  for (const line of block[1].split("\n")) {
    if (!line.trim()) continue;
    if (/^ +\S/.test(line) && blockKey) {
      out[blockKey] = `${out[blockKey]} ${line.trim()}`.trim();
      continue;
    }
    const m = line.match(/^([A-Za-z][\w-]*):(?: +(.*))?$/);
    if (!m) throw new Error(`not a "key: value" line: ${line}`);
    const [, key, raw = ""] = m;
    const value = raw.trim();
    if (key in out) throw new Error(`duplicate key: ${key}`);
    blockKey = /^[>|][+-]?$/.test(value) ? key : null;
    if (blockKey) out[key] = "";
    else if (/^"(?:[^"\\]|\\.)*"$/.test(value) || /^'(?:[^']|'')*'$/.test(value)) out[key] = value.slice(1, -1);
    else if (/^["'[\]{}>|*&!%#`@,]|^[-?:] |: |:$| #/.test(value)) throw new Error(`${key} needs quotes or a block scalar: ${value}`);
    else out[key] = value;
  }
  return out;
}

// The shell text in a SKILL.md: shell or untagged fences, and code spans (which covers the !`...` commands Claude Code
// runs on load). A span with no space is a name in prose, such as `@{upstream}`, not a command.
function shellSnippets(markdown) {
  const snippets = [];
  const prose = markdown.replace(/^[ \t]*```([^\n]*)\n([\s\S]*?)^[ \t]*```[ \t]*$/gm, (_, lang, body) => {
    if (/^(!|bash|sh|shell|zsh|console)?$/.test(lang.trim())) snippets.push(body);
    return "";
  });
  for (const [, span] of prose.matchAll(/`([^`\n]+)`/g)) if (/\s/.test(span.trim())) snippets.push(span);
  return snippets;
}

// The @{upstream} and @{u} refs that sit outside quotes. Claude Code reads the bare { as brace expansion and refuses
// the whole command in the default permission mode, so the skill does not load.
function unquotedRefs(shell) {
  const found = [];
  let quote = null;
  for (let i = 0; i < shell.length; i++) {
    const c = shell[i];
    if (c === "\\" && quote !== "'") i++;
    else if (quote) quote = c === quote ? null : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === "#" && (i === 0 || /\s/.test(shell[i - 1]))) while (i + 1 < shell.length && shell[i + 1] !== "\n") i++;
    else {
      const ref = shell.slice(i).match(/^@\{(?:upstream|u)\}/i);
      if (ref) found.push(ref[0]);
    }
  }
  return found;
}

test("plugin.json is valid and every folder in skills/ has a SKILL.md", limit, () => {
  const plugin = JSON.parse(readFileSync(join(root, ".claude-plugin", "plugin.json"), "utf8"));
  assert.ok(plugin.name && plugin.version && plugin.description, "plugin.json needs name, version and description");
  assert.ok(skills.length > 0, "skills/ is empty");
  assert.deepEqual(skills.filter((s) => !existsSync(fileOf(s))), [], "folders with no SKILL.md");
});

test("every skill's frontmatter parses, is named after its folder and has a description", limit, () => {
  for (const skill of skills) {
    let fm;
    assert.doesNotThrow(() => { fm = parseFrontmatter(read(skill)); }, `skills/${skill}/SKILL.md`);
    assert.equal(fm.name, skill, `skills/${skill}/SKILL.md: name must match the folder`);
    assert.ok(fm.description, `skills/${skill}/SKILL.md: description is missing or empty`);
  }
});

// The cap and its one exception live in the script, so they are not repeated here.
test("every skill's listing text is within the repo's cap", limit, () => {
  const r = spawnSync(process.execPath, [".github/scripts/check-listing-length.mjs"], { cwd: root, encoding: "utf8", timeout: 900 });
  assert.equal(r.status, 0, `${r.error ?? ""}${r.stdout}${r.stderr}`);
});

test("no skill has an unquoted @{upstream} or @{u} in a shell command", limit, () => {
  const bad = skills.flatMap((s) => shellSnippets(read(s)).flatMap(unquotedRefs).map((ref) => `skills/${s}/SKILL.md: ${ref}`));
  assert.deepEqual(bad, [], 'quote the ref: "@{upstream}...HEAD"');
});

test("the checks catch what they are for", limit, () => {
  const refs = (md) => shellSnippets(md).flatMap(unquotedRefs);
  assert.deepEqual(refs("!`git rev-list @{upstream}...HEAD`"), ["@{upstream}"]);
  assert.deepEqual(refs("Run `git log main@{u}..` first"), ["@{u}"]);
  assert.deepEqual(refs("```bash\n# don't\ngit log @{u}..\n```\n"), ["@{u}"]);
  assert.deepEqual(refs('!`echo "a @{u}"; git log @{u}..`'), ["@{u}"], "a quoted ref does not hide a bare one");
  assert.deepEqual(refs("!`git log \"@{u}..\"; git log '@{upstream}..'`"), []);
  assert.deepEqual(refs("The `@{upstream}` count"), [], "a ref named in prose is not a command");

  const parse = (yaml) => parseFrontmatter(`---\n${yaml}\n---\n`);
  assert.deepEqual(parse('name: a\ndescription: >-\n  one: two\n  three\nhint: "x: y"'), { name: "a", description: "one: two three", hint: "x: y" });
  for (const bad of ["name: a: b", 'name: "a', "name: a\nname: b", "name: a\n  stray", "just text"]) assert.throws(() => parse(bad), undefined, bad);
  assert.throws(() => parseFrontmatter("# no frontmatter\n"));
});

#!/usr/bin/env node
// What an improve run may not change, in one place. Used three times: hooks/guard.mjs while the session works,
// scripts/improve.mjs on the finished diff, and the improve-limits workflow on the PR.
//
//   node scripts/improve-limits.mjs --files <json> --count <n>     run from a checkout of the PR's base branch
//
// <json> is GitHub's "list pull request files" answer (pages may be nested); <n> is the PR's changed_files, so a
// list GitHub cut short fails instead of passing. Exit 0 within the limits, 1 over them, 2 bad arguments.
//
// The rules: under evals/ and in test files only new files, and none inside an existing eval case or fixture, where
// a new grader would change that case's score. evals/rejected-changes.md may gain rows. The guard, the workflows,
// the files that set which tests run (package.json, pom.xml and the like) and the improve run's own files never change.

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const REJECTED = "evals/rejected-changes.md";
const OWN = /^(hooks|\.github|\.claude-plugin|skills\/improve)\/|^scripts\/improve[^/]*\.mjs$|^\.claude\/settings[^/]*$/;
const TEST = /(^|\/)(evals|tests?|__tests__|e2e)\/|\.(test|spec)\.[^/]+$|(^|\/)(test_[^/]+|[^/]+_test|conftest)\.py$|[a-z0-9](Tests?|IT)\.(java|kt|cs)$|(^|\/)spec\/|_(test\.go|spec\.rb)$|(^|\/)((vitest|jest|playwright)\.config\.[^/]+|pytest\.ini)$/;
// Where a repo says which tests run. A change here can switch tests off without touching one.
const RUNNER = /(^|\/)(package\.json|pyproject\.toml|setup\.cfg|tox\.ini|\.mocharc\.[^/]+|vite\.config\.[^/]+|pom\.xml|build\.gradle(\.kts)?)$/;
const UNIT = /^(evals\/[^/]+\/[^/]+|(?:.*\/)?tests\/fixtures\/[^/]+)\//;

export const isTestPath = (path) => TEST.test(path);

/** Why an improve run may not write `path` (repo-relative, "/"), or null. `exists` answers for the state before the write. */
export function frozenReason(path, exists) {
  if (path === REJECTED) return null; // its own rule: rows may be added
  if (OWN.test(path) || OWN.test(`${path}/`)) return `${path} is part of the guard, the workflows or the improve run's own limits`;
  if (RUNNER.test(path)) return `${path} sets which tests run`;
  if (!TEST.test(path) && !TEST.test(`${path}/`)) return null; // the second: the folder itself, "rm -rf tests"
  if (exists(path)) return `${path} is an existing eval, grader or test`;
  const unit = path.match(UNIT)?.[1];
  return unit && exists(unit) ? `${path} would change the existing case or fixture ${unit}` : null;
}

const ROW = /^\| \d{4}-\d{2}-\d{2} \|.*\|\s*$/;
/** Whether a unified diff of the rejection log only adds rows. */
export function onlyAddsRows(patch) {
  const lines = String(patch ?? "").split("\n");
  const body = lines.slice(lines.findIndex((l) => l.startsWith("@@")));
  if (!body[0]?.startsWith("@@")) return false;
  const added = body.filter((l) => l.startsWith("+")).map((l) => l.slice(1));
  // A file with no final newline shows its last line as removed and added again.
  for (const l of body.filter((x) => x.startsWith("-"))) {
    const i = added.indexOf(l.slice(1));
    if (i < 0) return false;
    added.splice(i, 1);
  }
  return added.length > 0 && added.every((l) => ROW.test(l));
}

/** Every breach in a list of changed files, in GitHub's shape: {filename, status, previous_filename, patch}. */
export function checkFiles(files, exists) {
  return files.flatMap((f) => {
    if (f.filename === REJECTED || f.previous_filename === REJECTED)
      return f.status === "modified" && onlyAddsRows(f.patch) ? [] : [`${REJECTED} may only gain rows`];
    const paths = f.status === "renamed" ? [f.previous_filename, f.filename] : [f.filename];
    return paths.map((p) => frozenReason(p, exists)).filter(Boolean);
  });
}

function main(argv) {
  const val = (name) => argv[argv.indexOf(name) + 1];
  const count = Number(val("--count"));
  if (!argv.includes("--files") || !argv.includes("--count") || !Number.isInteger(count)) {
    console.error("usage: improve-limits.mjs --files <json> --count <changed files>");
    return 2;
  }
  const files = JSON.parse(readFileSync(val("--files"), "utf8")).flat();
  const problems = files.length === count ? checkFiles(files, existsSync) : [`GitHub listed ${files.length} of ${count} changed files, so the rest cannot be checked`];
  for (const p of problems) console.log(`improve-limits: ${p}`);
  if (!problems.length) console.log(`improve-limits: ${files.length} file(s), all within the limits`);
  return problems.length ? 1 : 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(main(process.argv.slice(2)));

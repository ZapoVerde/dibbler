#!/usr/bin/env node
// Proves the module preamble contract: every tracked TypeScript source file opens with the block
// docs/conventions.md specifies, and its @architectural-role names one of the allowed kinds
// docs/principles.md §8 allows.
//
// Why this exists: conventions.md says "every source file opens with this block" and §8 says
// "every module belongs to exactly one of five categories". Neither was checked by anything, so
// coverage decayed exactly where attention went elsewhere — the frontend. A written rule with no
// check is a preference. This is the check.
//
// --- The ratchet, and why it is not a loophole -----------------------------------------------
//
// This check was added to a codebase that already violates it in 89 places. A check that fails
// immediately gets ignored, disabled, or deleted; a check that only holds the line it was given
// gets adopted. So current violations are recorded in `verify-preambles.baseline.json`, and the
// check fails only on files that are NOT in that baseline and are not compliant.
//
// The baseline may only shrink. Every fix removes an entry (the check tells you to), and
// `--update-baseline` refuses to ADD to it — it can rewrite an existing entry's problems (a file
// can get worse, and that must be visible) but a file that is fully compliant disappears from it.
// A new non-compliant file has nowhere to hide: it is not in the baseline, so it fails.
//
//   node orchestrator/scripts/verify-preambles.mjs                  # ratchet: fail on new violations
//   node orchestrator/scripts/verify-preambles.mjs --strict         # ignore the baseline entirely
//   node orchestrator/scripts/verify-preambles.mjs --update-baseline # shrink/refresh after fixes
//   node orchestrator/scripts/verify-preambles.mjs --verbose        # list every compliant file too
//
// --- What it verifies, per file --------------------------------------------------------------
//
//   1. The first line opens a block comment (`/**`), not an import.
//   2. `@file` names the file's own repo-relative path (catches a copy-pasted preamble).
//   3. `@architectural-role` names exactly one of: Pure Function, Pure Presentation, Stateful
//      Owner, IO Wrapper, Orchestrator. The role is the text before the em dash and must match
//      one kind exactly — "Pure Function (parsing) + IO Wrapper (writes)" states two roles, which
//      §8 calls a defect, so it is reported as such rather than passed.
//   4. `@description`, `@api-declaration` and `@contract` are present, and @contract states all
//      three assertions (purity / state_ownership / external_io).
//   5. `@stamp` is a real YYYY-MM-DD date.
//
// --- What it deliberately does NOT do --------------------------------------------------------
//
//   - It does not judge whether a role is the *right* one. That is a reviewer's job (§8's "if a
//     file's role can't be stated in one line, it wasn't designed clearly enough"). A machine can
//     only see that one was stated.
//   - It does not require @stamp to equal the file's last commit date. conventions.md is explicit
//     that @stamp marks an intentional architectural change, not every edit, so a mismatch is
//     expected and is not a defect.
//   - It does not check shell, SQL, CSS or .mjs files. conventions.md specifies the TypeScript
//     block; other languages have their own headers where they have any.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(new URL('../..', import.meta.url).pathname);
const BASELINE_PATH = resolve(REPO_ROOT, 'orchestrator/scripts/verify-preambles.baseline.json');

const STRICT = process.argv.includes('--strict');
const UPDATE_BASELINE = process.argv.includes('--update-baseline');
const VERBOSE = process.argv.includes('--verbose');

/** docs/principles.md §8's five kinds, including the Pure Presentation kind that
 *  docs/conventions.md adds for rendering-only UI modules. The role is the text before the em
 *  dash and must be exactly one of these; text after the em dash is free description, which is
 *  what lets "IO Wrapper — dynamic plugin discovery" pass while keeping the vocabulary closed. */
const ROLES = ['Pure Function', 'Pure Presentation', 'Stateful Owner', 'IO Wrapper', 'Orchestrator'];

/** Files exempt from the preamble requirement, each with the reason. Keep this list short and
 *  justified: it is the only escape hatch, and an unjustified entry defeats the check. */
const EXEMPT = new Map([
  // Build tooling, not application code: nothing here runs in the app, imports the app, or has a
  // role among the five kinds. Giving it a preamble would mean inventing a category for it, which
  // is the failure mode this check exists to catch.
  ['frontend/vite.config.ts', 'build-time Vite configuration; not part of the running application'],
]);

/** Directories that are build output, not source. */
const EXCLUDED_DIRS = ['dist/', 'node_modules/'];

function trackedSources() {
  // --cached --others --exclude-standard: committed files plus new, non-ignored ones. Including
  // untracked files matters because an agent writes a file seconds before it is committed, and a
  // check that cannot see it cannot fail it. Ignored paths (dist, node_modules) stay out via
  // --exclude-standard, and the explicit filter below catches anything a component's own
  // .gitignore does not.
  const out = execFileSync(
    'git',
    ['-C', REPO_ROOT, 'ls-files', '--cached', '--others', '--exclude-standard', '*.ts', '*.tsx'],
    { encoding: 'utf8' },
  );
  return out
    .split('\n')
    .filter(Boolean)
    .filter((file) => !EXCLUDED_DIRS.some((dir) => file.includes(dir)))
    .sort();
}

/** The text of the opening block comment, or null when the file does not open with one. */
function preambleOf(source) {
  const firstLine = source.split('\n')[0].trim();
  if (!firstLine.startsWith('/**')) return null;
  const end = source.indexOf('*/');
  return end === -1 ? null : source.slice(0, end);
}

/** @returns {string[]} every distinct problem with this file's preamble; empty means compliant. */
function checkFile(file) {
  const source = readFileSync(resolve(REPO_ROOT, file), 'utf8');
  const problems = [];

  const preamble = preambleOf(source);
  if (preamble === null) {
    problems.push('does not open with a /** … */ module preamble');
    return problems;
  }

  // @file must name this file. A wrong value means the preamble was copied from somewhere else,
  // which is the failure mode a presence-only check cannot catch.
  const declaredFile = preamble.match(/^ \* @file (\S+)/m)?.[1];
  if (!declaredFile) problems.push('missing @file');
  else if (declaredFile !== file) problems.push(`@file names a different file ("${declaredFile}")`);

  const stamp = preamble.match(/^ \* @stamp (\S+)/m)?.[1];
  if (!stamp) problems.push('missing @stamp');
  else if (!/^\d{4}-\d{2}-\d{2}$/.test(stamp)) problems.push(`@stamp "${stamp}" is not YYYY-MM-DD`);
  else if (Number.isNaN(Date.parse(stamp))) problems.push(`@stamp "${stamp}" is not a real date`);

  const role = preamble.match(/^ \* @architectural-role (.+)$/m)?.[1]?.trim();
  if (!role) {
    problems.push('missing @architectural-role');
  } else {
    // The role is everything before the first dash separator; everything after it is description.
    // Matched EXACTLY, not by prefix: a prefix match would accept "Pure Functions" (plural),
    // "Pure Function (request parsing) + IO Wrapper (…)" (two roles), and "Pure-ish IO Wrapper".
    // Those are precisely the cases §8 calls a defect, so accepting them would make this check
    // report compliance it has not verified.
    const token = role.split(/ [—–] /)[0].trim();
    if (!ROLES.includes(token)) {
      const dual = token.includes(' + ');
      problems.push(
        dual
          ? `@architectural-role declares two roles ("${token}") — principles.md §8 allows exactly one`
          : `@architectural-role is not an allowed kind ("${token}")`,
      );
    }
  }

  if (!/^ \* @description/m.test(preamble)) problems.push('missing @description');
  if (!/^ \* @api-declaration/m.test(preamble)) problems.push('missing @api-declaration');

  if (!/^ \* @contract/m.test(preamble)) {
    problems.push('missing @contract');
  } else {
    // Both spellings in the codebase are accepted: the multi-line form
    //     assertions:
    //       purity: …
    // and the compact one-liner
    //     assertions: { purity: pure, state_ownership: [], external_io: [] }
    for (const field of ['purity', 'state_ownership', 'external_io']) {
      if (!new RegExp(`\\b${field}\\b`).test(preamble)) {
        problems.push(`@contract does not state ${field}`);
      }
    }
  }

  return problems;
}

function readBaseline() {
  if (!existsSync(BASELINE_PATH)) return new Map();
  const raw = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  return new Map(Object.entries(raw.entries ?? {}));
}

function writeBaseline(entries) {
  const body = {
    // Written by verify-preambles.mjs --update-baseline. Sorted so the diff of a fix is a removal
    // and nothing else.
    $comment:
      'Files that already violated the module-preamble contract when the check was introduced. ' +
      'This list may only shrink: fix a file, re-run with --update-baseline, and its entry goes. ' +
      'A file not in this list must be fully compliant.',
    count: Object.keys(entries).length,
    entries,
  };
  writeFileSync(BASELINE_PATH, `${JSON.stringify(body, null, 2)}\n`);
}

const files = trackedSources();
const results = [];

for (const file of files) {
  if (EXEMPT.has(file)) {
    if (VERBOSE) console.log(`skip: ${file} (${EXEMPT.get(file)})`);
    continue;
  }
  results.push({ file, problems: checkFile(file) });
}

// --- --update-baseline: rewrite the record from the current tree, refusing to grow it ---------

if (UPDATE_BASELINE) {
  // Bootstrap: the first run has no baseline file, and recording the existing backlog is the whole
  // point of that run. Every run after it may only shrink the list.
  const bootstrapping = !existsSync(BASELINE_PATH);
  const previous = readBaseline();
  const next = {};
  for (const { file, problems } of results) {
    if (problems.length > 0) next[file] = problems;
  }

  if (!bootstrapping) {
    const added = Object.keys(next).filter((file) => !previous.has(file));
    if (added.length > 0) {
      console.error(`verify-preambles: refusing to grow the baseline with ${added.length} new file(s):`);
      for (const file of added) console.error(`  ${file}`);
      console.error('');
      console.error('Those files were compliant when the baseline was written, so the regression is in');
      console.error('the file, not the baseline. Fix the file (docs/conventions.md), then re-run.');
      process.exit(1);
    }
  }

  writeBaseline(next);
  const fixed = [...previous.keys()].filter((file) => !(file in next)).length;
  if (bootstrapping) {
    console.log(`verify-preambles: baseline created — ${Object.keys(next).length} existing violation(s) recorded.`);
  } else {
    console.log(
      `verify-preambles: baseline updated — ${Object.keys(next).length} known violation(s), ` +
        `${fixed} file(s) now compliant and removed.`,
    );
  }
  process.exit(0);
}

// --- normal run: fail on anything not already recorded ----------------------------------------

const baseline = readBaseline();
const enforced = results.filter(({ problems }) => problems.length > 0);
const newViolations = enforced.filter(({ file }) => !baseline.has(file));
const fixedSinceBaseline = [...baseline.keys()].filter(
  (file) => !enforced.some((entry) => entry.file === file),
);

if (STRICT) {
  if (enforced.length > 0) {
    report(enforced);
    process.exit(1);
  }
  console.log(`preamble verification passed (strict) — ${results.length} files, all compliant`);
  process.exit(0);
}

if (newViolations.length > 0) {
  console.error(`preamble verification FAILED — ${newViolations.length} new violation(s)\n`);
  report(newViolations);
  console.error('These files are not in verify-preambles.baseline.json, so they are new regressions.');
  console.error('Fix per docs/conventions.md, or — if the baseline genuinely needs updating after a');
  console.error('fix — run: node orchestrator/scripts/verify-preambles.mjs --update-baseline');
  process.exit(1);
}

console.log(
  `preamble verification passed — ${results.length} files checked, ` +
    `${baseline.size} known violation(s) still recorded, 0 new`,
);
if (fixedSinceBaseline.length > 0) {
  console.log(
    `  ${fixedSinceBaseline.length} file(s) in the baseline are now compliant — run ` +
      `--update-baseline to drop them and keep the ratchet honest.`,
  );
}
if (VERBOSE) {
  for (const { file, problems } of results) {
    console.log(`${problems.length > 0 ? 'known' : 'ok'}: ${file}`);
  }
}

function report(entries) {
  // Group by problem so the output reads as a work list rather than pages of prose: the whole
  // point is to make the shape of the gap obvious at a glance.
  const byProblem = new Map();
  for (const { file, problems } of entries) {
    for (const problem of problems) {
      if (!byProblem.has(problem)) byProblem.set(problem, []);
      byProblem.get(problem).push(file);
    }
  }
  for (const [problem, affected] of [...byProblem.entries()].sort((a, b) => b[1].length - a[1].length)) {
    console.error(`${affected.length} × ${problem}`);
    for (const file of affected.slice(0, 8)) console.error(`      ${file}`);
    if (affected.length > 8) console.error(`      … and ${affected.length - 8} more`);
    console.error('');
  }
}

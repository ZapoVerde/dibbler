#!/usr/bin/env node
// Proves a branch does not reuse a migration number that the branch it will merge into already uses.
//
// Why this exists: three sessions each picked "the next free number" from three different bases and
// all picked 0150 — `0150_vision_connections.sql` on main, a recipe-rating migration here, and a
// schedule-kinds migration on a third branch. Two of them were applied before anyone noticed, which
// is the expensive version of the mistake: an applied file cannot be renumbered without editing the
// ledger, so the collision becomes permanent (see db/migrations/README.md's note on 0060).
//
// The rule was written down and still missed, because the person picking the number was looking at
// their own tree. A check catches it where the mistake is actually made — before the merge.
//
// --- What it checks ---------------------------------------------------------------
//
//   1. **Against the merge target.** Every migration this branch ADDS must not share its numeric
//      prefix with any migration the base ref has. This is the collision that happened.
//   2. **Within the tree.** No two migration files may share a prefix. This is the 0060 case, and
//      it is only reported for files this branch adds — the existing 0060 pair is recorded history
//      and renaming an applied file is worse than the collision.
//
// A prefix is the leading digits of the filename (`0150_recipe_rating.sql` → `0150`). Files without
// one (`9999_record_initdb_ledger.sh`, `README.md`) are ignored: they are not versioned migrations.
//
// --- The base ref -------------------------------------------------------------------
//
// `--base <ref>` wins. Otherwise `origin/main`, then `main`. If none resolves (a clone with no
// remote, or a detached checkout with no local main), the check says so and passes: it is a merge
// guard, and a repository that cannot name its merge target cannot be judged by one. Silence would
// be worse than either answer, so it prints why it skipped.
//
// Run: node orchestrator/scripts/verify-migration-numbers.mjs [--base <ref>]

import { execFileSync } from 'node:child_process';
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** Where migrations live. Core first, then both package roots the loader scans. */
const ROOTS = ['db/migrations', 'plugins', 'plugins-ext'];

function git(args) {
  return execFileSync('git', ['-C', REPO_ROOT, ...args], { encoding: 'utf8' }).trim();
}

/** True when `ref` names a commit that exists here. */
function refExists(ref) {
  try {
    git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

function baseFromArgs() {
  const index = process.argv.indexOf('--base');
  if (index !== -1 && process.argv[index + 1]) return process.argv[index + 1];
  return null;
}

/** The prefix of a migration filename, or null when the file is not a numbered migration. */
function prefixOf(filename) {
  return filename.match(/^(\d+)_/)?.[1] ?? null;
}

/** Every tracked migration file in the repo at `ref`, as { dir, filename } pairs. */
function migrationsAt(ref) {
  // --cached/--others for the working tree, ls-tree for a commit. Both are asked for the same three
  // roots so a package migration is judged by the same rule as a core one.
  const files =
    ref === null
      ? git(['ls-files', '--cached', '--others', '--exclude-standard'])
      : git(['ls-tree', '-r', '--name-only', ref]);
  return files
    .split('\n')
    .filter(Boolean)
    .map((path) => {
      const match = path.match(/^(.*\/migrations)\/([^/]+)$/);
      // Only `<something>/migrations/<file>` is a migration. `db/migrations/README.md` is in that
      // shape but has no number, and prefixOf drops it below.
      return match ? { dir: match[1], filename: match[2] } : null;
    })
    .filter(Boolean);
}

/** Every migration directory that exists on disk, so an untracked file is still seen. */
function migrationDirsOnDisk() {
  const dirs = ['db/migrations'];
  for (const root of ['plugins', 'plugins-ext']) {
    const full = join(REPO_ROOT, root);
    if (!existsSync(full)) continue;
    for (const entry of readdirSync(full, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const dir = join(full, entry.name, 'migrations');
      if (existsSync(dir)) dirs.push(`${root}/${entry.name}/migrations`);
    }
  }
  return dirs;
}

function main() {
  const problems = [];
  const base = baseFromArgs() ?? (refExists('origin/main') ? 'origin/main' : refExists('main') ? 'main' : null);

  // The files this branch adds, relative to the merge target. Both checks key off this: a collision
  // that already exists in the base is recorded history, not something this branch can fix — renaming
  // an applied file is worse than the collision (see db/migrations/README.md).
  //
  // Three sources, because a migration is "new" in three different states and only one of them is
  // committed. The mistake this check exists for is made in the minute after the file is written:
  //
  //   git diff <base>              → the working tree and index, so a staged or unstaged new file counts
  //   git ls-files --others        → untracked, i.e. written but never `git add`ed
  //
  // Using `git diff ${base}...HEAD` alone would miss both, and would pass exactly when it matters.
  const committed = base === null
    ? git(['ls-files', '--cached', '--', ...ROOTS])
    : git(['diff', '--name-only', '--diff-filter=A', base, '--', ...ROOTS]);
  const untracked = git(['ls-files', '--others', '--exclude-standard', '--', ...ROOTS]);
  const addedSet = new Set(
    `${committed}\n${untracked}`.split('\n').filter(Boolean),
  );

  const isMigration = (path) => /^.*\/migrations\/[^/]+$/.test(path);
  const addedMigrations = [...addedSet]
    .filter(isMigration)
    .map((path) => {
      const match = path.match(/^(.*\/migrations)\/([^/]+)$/);
      return { dir: match[1], filename: match[2], prefix: prefixOf(match[2]) };
    })
    .filter((entry) => entry.prefix !== null);

  // --- 1. duplicates inside the working tree -------------------------------------------------
  // Judged per directory, because two packages may legitimately both have a 0001 (transit and
  // seqta each do). The collision that matters is two files in ONE directory claiming one number.
  const onDisk = migrationDirsOnDisk().flatMap((dir) =>
    readdirSync(join(REPO_ROOT, dir))
      .map((filename) => ({ dir, filename, prefix: prefixOf(filename) }))
      .filter((entry) => entry.prefix !== null),
  );

  const byDirPrefix = new Map();
  for (const entry of onDisk) {
    const key = `${entry.dir}|${entry.prefix}`;
    const list = byDirPrefix.get(key) ?? [];
    list.push(entry.filename);
    byDirPrefix.set(key, list);
  }
  for (const [key, filenames] of byDirPrefix) {
    if (filenames.length < 2) continue;
    const [dir, prefix] = key.split('|');
    // Fail only when this branch actually adds one of the colliding files.
    if (!filenames.some((filename) => addedSet.has(`${dir}/${filename}`))) continue;
    problems.push(`${dir}: ${filenames.join(' and ')} share a prefix (${prefix})`);
  }

  // --- 2. against the merge target -----------------------------------------------------------
  if (base === null) {
    console.log('migration numbers: no merge target (origin/main, then main) — checked this tree only.');
    console.log('migration numbers: pass --base <ref> to check against a specific branch.');
  } else {
    const basePrefixes = new Map();
    for (const entry of migrationsAt(base)) {
      const prefix = prefixOf(entry.filename);
      if (prefix === null) continue;
      // Keyed by directory: a package's 0001 does not collide with core's.
      const key = `${entry.dir}|${prefix}`;
      if (!basePrefixes.has(key)) basePrefixes.set(key, entry.filename);
    }

    for (const entry of addedMigrations) {
      const clash = basePrefixes.get(`${entry.dir}|${entry.prefix}`);
      if (clash) {
        problems.push(
          `${entry.dir}/${entry.filename} reuses ${entry.prefix}, which ${base} already has as ${clash}`,
        );
      }
    }
  }

  if (problems.length > 0) {
    console.error(`migration numbers: ${problems.length} problem(s)${base === null ? '' : ` against ${base}`}:`);
    for (const problem of problems) console.error(`  FAIL: ${problem}`);
    console.error('');
    console.error('Pick the next free number on the branch you are merging INTO, not your own:');
    console.error(`  git ls-tree -r --name-only ${base ?? 'origin/main'} db/migrations | sort | tail`);
    process.exitCode = 1;
    return;
  }

  console.log(
    `migration numbers: ${addedMigrations.length} new migration(s) checked${base === null ? '' : ` against ${base}`}, none reused a number it already has.`,
  );
}

main();

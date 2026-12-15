// Proves the migration-number check catches the collision it exists for, and does not cry wolf on
// the ones that are legitimate.
//
// The mistake it guards is made in a minute: a file is written, named from whatever `ls | tail` said
// on the author's own tree, and merged into a branch that already used that number. Three sessions
// did exactly that with 0150 (db/migrations/README.md records it). A check that only sees committed
// work, or only compares filenames, would pass at the moment it matters — so this exercises the
// script against throwaway fixtures instead of trusting it to be right.
//
// Two things are asserted:
//
//   1. A branch that adds a migration whose prefix the merge target already uses is refused, and the
//      message names both files so the number to pick is obvious.
//   2. A package's own 0001 does not collide with core's 0001, and two packages may both start at
//      0001 — because numbers are scoped per migrations directory, not globally.
//
// Run: node orchestrator/scripts/verify-migration-numbers.fixture.mjs

import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = new URL('./verify-migration-numbers.mjs', import.meta.url).pathname;

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function sh(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

/**
 * A throwaway repo with one commit on `origin/main` holding a migration at 0150, then a branch that
 * adds its own 0150. The script is copied in so it resolves REPO_ROOT at the fixture, not at this
 * checkout.
 */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mignum-'));
  sh(root, ['init', '-q', '-b', 'main']);
  sh(root, ['config', 'user.email', 'fixture@example.test']);
  sh(root, ['config', 'user.name', 'fixture']);

  mkdirSync(join(root, 'db', 'migrations'), { recursive: true });
  mkdirSync(join(root, 'orchestrator', 'scripts'), { recursive: true });
  // The script resolves REPO_ROOT as two levels above itself, so it needs a real copy here.
  writeFileSync(
    join(root, 'orchestrator', 'scripts', 'verify-migration-numbers.mjs'),
    execFileSync('cat', [SCRIPT], { encoding: 'utf8' }),
  );
  writeFileSync(join(root, 'db', 'migrations', '0150_vision_connections.sql'), 'select 1;\n');
  writeFileSync(join(root, 'db', 'migrations', '0151_existing.sql'), 'select 1;\n');
  sh(root, ['add', '-A']);
  sh(root, ['commit', '-q', '-m', 'base']);
  // `origin/main` without a network: a remote ref pointing at this same commit.
  sh(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  sh(root, ['checkout', '-q', '-b', 'feature']);
  return root;
}

function run(root) {
  try {
    return { code: 0, output: execFileSync('node', [join(root, 'orchestrator', 'scripts', 'verify-migration-numbers.mjs'), '--base', 'origin/main'], { cwd: root, encoding: 'utf8', stdio: 'pipe' }) };
  } catch (err) {
    return { code: err.status ?? 1, output: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

// --- 1. a reused number is refused ----------------------------------------------------------
{
  const root = fixture();
  writeFileSync(join(root, 'db', 'migrations', '0150_recipe_rating.sql'), 'alter table t add column c int;\n');

  const { code, output } = run(root);
  assert(code === 1, 'a migration reusing the merge target’s number fails the check');
  assert(
    /0150_recipe_rating\.sql reuses 0150, which origin\/main already has as 0150_vision_connections\.sql/.test(output),
    'and the message names both files, so the number to pick is obvious',
  );
  rmSync(root, { recursive: true, force: true });
}

// --- 2. a free number passes, untracked or committed ----------------------------------------
{
  const root = fixture();
  writeFileSync(join(root, 'db', 'migrations', '0152_recipe_rating.sql'), 'alter table t add column c int;\n');

  // Untracked is the state that matters: a file is written minutes before it is committed.
  const untracked = run(root);
  assert(untracked.code === 0, 'a free number passes while the file is still untracked');

  sh(root, ['add', '-A']);
  sh(root, ['commit', '-q', '-m', 'add 0152']);
  const committed = run(root);
  assert(committed.code === 0, 'and still passes once committed');
  assert(/1 new migration\(s\) checked/.test(committed.output), 'counting the file it checked');
  rmSync(root, { recursive: true, force: true });
}

// --- 3. numbers are scoped per directory ----------------------------------------------------
{
  const root = fixture();
  // Two packages starting their own sequences at 0001, while core already has 0150/0151. Neither is
  // a collision: the number is scoped to a migrations directory, not to the repository.
  for (const pkg of ['transit', 'seqta']) {
    mkdirSync(join(root, 'plugins', pkg, 'migrations'), { recursive: true });
    writeFileSync(join(root, 'plugins', pkg, 'migrations', '0001_first.sql'), 'select 1;\n');
  }

  const { code, output } = run(root);
  assert(code === 0, 'two packages may each own a 0001 — numbers are scoped to a migrations directory');
  assert(/2 new migration\(s\) checked/.test(output), 'and every new file in every root is counted');
  rmSync(root, { recursive: true, force: true });
}

if (process.exitCode) {
  console.error('\nmigration-number verification FAILED');
  process.exit(1);
}
console.log('\nmigration-number verification passed');

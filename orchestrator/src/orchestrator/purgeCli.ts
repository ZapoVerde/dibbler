/**
 * @file orchestrator/src/orchestrator/purgeCli.ts
 * @stamp 2026-11-11
 * @architectural-role Orchestrator — the operator command line for purging one package
 * @description
 * Destroys one package's data, by its manifest id. This is an operator action, not a UI one: its only
 * undo is a backup, so it is a command with a `--dry-run` rather than a button.
 *
 * No shebang, deliberately: it is run as `node orchestrator/dist/orchestrator/purgeCli.js` inside the
 * orchestrator container, which is where node and the compiled dist live. `scripts/purge.sh` wraps
 * that call and injects the credentials.
 *
 * **It connects as the superuser, and it has to.** Every application table is owned by
 * `dibbler_admin`; `dibbler_app` has no CREATE and no table ownership, so `drop table` as the app
 * role fails with `must be owner of table …` — verified live. Purging is DDL, exactly like
 * migrations, and gets the same privileges for the same reason. `scripts/purge.sh` supplies them
 * from `secrets.enc.env`; without them this refuses to start rather than half-cleaning a package.
 *
 * `--plugin core` is refused. `core` is the migration ledger's id for db/migrations/, so accepting it
 * would let a typo try to delete the platform's own bookkeeping.
 *
 * @api-declaration
 * (entry point — no exports)
 *   node orchestrator/dist/orchestrator/purgeCli.js --plugin <id> [--dry-run]
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, filesystem via purge.ts)
 *     state_ownership: []
 *     external_io:     [Postgres, the filesystem]
 */

import { Pool } from 'pg';
import { createPostgresClient } from '../io/postgres.js';
import { formatPurgeReport, purgePlugin } from './purge.js';

function usage(message?: string): never {
  if (message) console.error(`purge: ${message}`);
  console.error('usage: purgeCli --plugin <id> [--dry-run]');
  process.exit(1);
}

const argv = process.argv.slice(2);
let pluginId = '';
let dryRun = false;

for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (arg === '--plugin') {
    pluginId = argv[i + 1] ?? '';
    i += 1;
  } else if (arg.startsWith('--plugin=')) {
    pluginId = arg.slice('--plugin='.length);
  } else if (arg === '--dry-run') {
    dryRun = true;
  } else if (arg === '--help' || arg === '-h') {
    usage();
  } else {
    usage(`unrecognised argument "${arg}"`);
  }
}

if (!pluginId) usage('--plugin <id> is required');
if (pluginId === 'core') usage('refusing to purge the reserved id "core"');

// Superuser, not the app role: dropping a table requires ownership and dibbler_app owns none of
// them. A missing password is a hard stop — a purge that silently ran with insufficient privileges
// would delete the rows it could and leave the schema, which is the worst of both outcomes.
const user = process.env.DIBBLER_PG_SUPERUSER ?? 'dibbler_admin';
const password = process.env.DIBBLER_PG_SUPERUSER_PASSWORD;
if (!password) {
  console.error(
    'purge: DIBBLER_PG_SUPERUSER_PASSWORD is not set. Purging drops tables, which needs the owner ' +
      'role; run it through scripts/purge.sh, which supplies these from secrets.enc.env.',
  );
  process.exit(1);
}

const pool = new Pool({
  host: process.env.DIBBLER_PG_HOST ?? 'postgres',
  port: Number(process.env.DIBBLER_PG_PORT ?? 5432),
  user,
  password,
  database: process.env.DIBBLER_PG_DATABASE ?? 'dibbler',
});

try {
  const db = createPostgresClient(pool);
  const report = await purgePlugin({ db, pluginId, dryRun });
  console.log(formatPurgeReport(report));
  if (report.refused) {
    console.log('\nnothing was changed. Remove the dependents above and re-run.');
  } else if (dryRun) {
    console.log('\ndry run: nothing was changed. Re-run without --dry-run to apply.');
  }
} catch (err) {
  console.error('purge failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await pool.end();
}

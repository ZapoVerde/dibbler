/**
 * @stamp 2026-11-12
 * @file orchestrator/src/scripts/resealLegacy.ts
 * @architectural-role IO Wrapper — one-shot migration of pre-sealing ciphertext into `v2.` values
 * @description
 * `open()` used to fall back to the legacy `encrypt()` format so a SEQTA session cookie written before
 * sealing survived the deploy that introduced it. That fallback skipped the AAD check, which made
 * `open()` a general decryptor: measured on the live database, a package declaring no credentials
 * recovered the deployment Brave key by handing it `provider_credentials.ciphertext`.
 *
 * The compatibility read is therefore gone, and every legacy value has to be converted or it becomes
 * unreadable. This script does that conversion. It is the reason the fallback could be removed at
 * all.
 *
 * **It connects as the superuser, and it has to.** Both tables it rewrites
 * (`seqta_sessions`, `unstructured_notes`) are RLS-forced, and `withSystemScope` sets no
 * `app.current_user_id` — so the first version of this script, reading through the app client,
 * counted zero rows and cheerfully reported "nothing to do" against five legacy values. A migration
 * that converts nothing is worse than one that fails, so it fails closed now: if the superuser
 * password is absent it refuses to start rather than reporting success. Same precedent as
 * `purgeCli`, which also drops tables and therefore also runs as the owner.
 *
 * The AAD is the package that owns the data:
 *
 *   seqta_sessions       → 'seqta'                (the School package seals it)
 *   unstructured_notes   → 'document-ingestion'   (plugins/document-ingestion seals it)
 *
 * Anything already `v2.` is skipped, so the script is idempotent and safe to run on every deploy.
 * A row it cannot attribute is reported and left alone rather than guessed at — the alternative is
 * sealing a value to a package that will never ask for it, which is silent data loss.
 *
 * @api-declaration
 * (entry point — `node dist/scripts/resealLegacy.js` inside the orchestrator image, with
 * DIBBLER_PG_SUPERUSER_PASSWORD set)
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres read/write; AES via the field cipher)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import { Pool } from 'pg';
import { createPostgresClient } from '../io/postgres.js';
import { createFieldCipher } from '../io/fieldCipher.js';

/** Which package's sealing key each table's rows belong to. A table with no entry is not touched:
 *  the list is the whole statement of intent. */
const OWNER_BY_TABLE: ReadonlyArray<{
  table: string;
  columns: readonly string[];
  aad: string;
}> = [
  { table: 'seqta_sessions', columns: ['ciphertext'], aad: 'seqta' },
  { table: 'unstructured_notes', columns: ['raw_text', 'summary_short'], aad: 'document-ingestion' },
];

interface Plan {
  table: string;
  column: string;
  aad: string;
  rows: number;
}

async function main(): Promise<void> {
  const cipher = createFieldCipher();

  const superuser = process.env.DIBBLER_PG_SUPERUSER ?? 'dibbler_admin';
  const password = process.env.DIBBLER_PG_SUPERUSER_PASSWORD;
  if (!password) {
    throw new Error(
      'DIBBLER_PG_SUPERUSER_PASSWORD is not set. This rewrites RLS-forced columns, which the app ' +
        'role cannot see — reading as the app role silently found zero rows. Run it through ' +
        'scripts/reseal-legacy.sh, which supplies these from secrets.enc.env.',
    );
  }

  const pool = new Pool({
    host: process.env.DIBBLER_PG_HOST,
    port: Number(process.env.DIBBLER_PG_PORT ?? 5432),
    user: superuser,
    password,
    database: process.env.DIBBLER_PG_DATABASE,
  });
  const db = createPostgresClient(pool);

  const plans: Plan[] = [];

  try {
    for (const { table, columns, aad } of OWNER_BY_TABLE) {
      for (const column of columns) {
        // A missing table or column is not a failure: a package may never have been installed.
        const exists = await db.withSystemScope((session) =>
          session.query<{ present: boolean }>(
            'select to_regclass($1) is not null as present',
            [`public.${table}`],
          ),
        );
        if (exists[0]?.present !== true) continue;

        const count = await db.withSystemScope((session) =>
          session.query<{ n: string }>(
            `select count(*)::text as n from ${table}
              where ${column} is not null and left(${column}, 3) <> 'v2.'`,
          ),
        );
        plans.push({ table, column, aad, rows: Number(count[0]?.n ?? 0) });
      }
    }

    const total = plans.reduce((sum, plan) => sum + plan.rows, 0);
    if (total === 0) {
      console.log('reseal-legacy: no legacy ciphertext found — nothing to do');
      return;
    }

    for (const plan of plans) {
      if (plan.rows === 0) continue;
      console.log(`reseal-legacy: ${plan.table}.${plan.column} — ${plan.rows} row(s) → aad "${plan.aad}"`);

      // Read, decrypt, re-seal, write — one row at a time, so a value that fails to decrypt stops
      // at that row with its identity rather than leaving a half-converted column. `ctid` is the
      // row's physical address, which is enough to address it without assuming a primary key: the
      // two tables this touches have different ones (and `unstructured_notes` is addressed by
      // note_id, not user_id).
      const rows = await db.withSystemScope((session) =>
        session.query<{ ctid: string; value: string }>(
          `select ctid::text as ctid, ${plan.column} as value
             from ${plan.table}
            where ${plan.column} is not null and left(${plan.column}, 3) <> 'v2.'`,
        ),
      );

      for (const row of rows) {
        let sealed: string;
        try {
          sealed = cipher.seal(cipher.decrypt(row.value), plan.aad);
        } catch (err) {
          console.error(
            `reseal-legacy: ${plan.table}.${plan.column} row ${row.ctid} could not be read — ` +
              'leaving it as it is rather than writing a value that loses data',
            err instanceof Error ? err.message : err,
          );
          continue;
        }
        await db.withSystemScope((session) =>
          session.query(`update ${plan.table} set ${plan.column} = $1 where ctid = $2::tid`, [
            sealed,
            row.ctid,
          ]),
        );
      }
    }

    const after = await db.withSystemScope(async (session) => {
      const out: Array<{ what: string; n: number }> = [];
      for (const plan of plans) {
        const count = await session.query<{ n: string }>(
          `select count(*)::text as n from ${plan.table}
            where ${plan.column} is not null and left(${plan.column}, 3) <> 'v2.'`,
        );
        out.push({ what: `${plan.table}.${plan.column}`, n: Number(count[0]?.n ?? 0) });
      }
      return out;
    });

    const remaining = after.reduce((sum, entry) => sum + entry.n, 0);
    console.log(
      remaining === 0
        ? 'reseal-legacy: all legacy values are now v2 — the fallback can be removed'
        : `reseal-legacy: ${remaining} value(s) still legacy: ${after
            .filter((entry) => entry.n > 0)
            .map((entry) => `${entry.what} ${entry.n}`)
            .join(', ')}`,
    );
    if (remaining > 0) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

await main();

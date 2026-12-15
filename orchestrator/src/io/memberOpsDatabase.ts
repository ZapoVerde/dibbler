/**
 * @file orchestrator/src/io/memberOpsDatabase.ts
 * @stamp 2026-11-12
 * @architectural-role IO Wrapper — the optional second Postgres identity that may write the two
 *   privileged `users` columns
 * @description
 * `dibbler_app` is the role the orchestrator connects as — and the same `deps.db` every package
 * receives. Before 0126 it held UPDATE on all of `users`, so a package could run
 * `update users set is_admin = true` and promote the deployment. RLS cannot fix that (policies are
 * row predicates, the loop readers run unscoped, and a holder of the client can set the scope
 * itself), so the capability was separated instead: `dibbler_app` lost the two columns and
 * `dibbler_member_ops` kept them. This module is that second connection.
 *
 * Deliberately built like io/agentDatabase.ts — a separate pool, a probe that proves which role it
 * actually landed as, and non-fatal failure — because the failure mode is the same shape: the app
 * must boot without it, and the Users panel must say why rather than appear to work.
 *
 * Optional, and that is a real deployment state: an install that has not set
 * DIBBLER_MEMBER_OPS_PASSWORD gets no ops pool, so the Users panel can list and rename members but
 * cannot grant or revoke admin. `io/users.ts` throws a message naming the missing secret at that
 * point, which is more useful than a silent no-op.
 *
 * @api-declaration
 * startMemberOpsDatabase(env?, createPool?) — a PostgresClient for the member-ops role, or
 *   undefined when the secret is unset or the role is unreachable. createPool is injectable so a
 *   verification can pass a fake instead of a real Pool.
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs a pool; opens one probe connection)
 *     state_ownership: []
 *     external_io:     [Postgres (member-ops role)]
 */

import { Pool } from 'pg';
import { log } from './logger.js';
import { createPostgresClient, type Pool as PoolShape, type PostgresClient } from './postgres.js';

export interface MemberOpsPool extends PoolShape {
  query(sql: string): Promise<{ rows: Array<Record<string, unknown>> }>;
  end(): Promise<void>;
}

export interface MemberOpsPoolConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  max: number;
  application_name: string;
}

export type MemberOpsPoolFactory = (config: MemberOpsPoolConfig) => MemberOpsPool;

function requireEnv(name: string, env: NodeJS.ProcessEnv): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

export const MEMBER_OPS_ROLE = 'dibbler_member_ops';

export async function startMemberOpsDatabase(
  env: NodeJS.ProcessEnv = process.env,
  createPool: MemberOpsPoolFactory = (config) => new Pool(config),
): Promise<PostgresClient | undefined> {
  const password = env.DIBBLER_MEMBER_OPS_PASSWORD;
  if (!password) {
    log.warn(
      'member-ops database identity disabled (DIBBLER_MEMBER_OPS_PASSWORD unset) — the Users panel ' +
        'can list and rename members but cannot grant or revoke admin. ' +
        'db/migrations/0126_member_role_separation.sh creates the role; set the secret and restart.',
    );
    return undefined;
  }

  // One connection: role writes are rare and serialised by a human clicking a checkbox.
  const pool = createPool({
    host: requireEnv('DIBBLER_PG_HOST', env),
    port: Number(env.DIBBLER_PG_PORT ?? 5432),
    database: requireEnv('DIBBLER_PG_DATABASE', env),
    user: MEMBER_OPS_ROLE,
    password,
    max: 1,
    application_name: 'dibbler-member-ops',
  });

  // The probe proves which role landed, not merely that the password worked. A password copied from
  // the wrong secret would otherwise look like a working connection until the first grant failed.
  try {
    const probe = await pool.query('select current_user as role');
    const role = probe.rows[0]?.role;
    if (role !== MEMBER_OPS_ROLE) {
      log.error(
        `member-ops connection landed as "${String(role)}", not "${MEMBER_OPS_ROLE}" — ` +
          'the Users panel will not be able to grant admin',
      );
      await pool.end();
      return undefined;
    }
    log.info('member-ops database identity ready (role writes go through app_member_apply_role)');
  } catch (err) {
    log.error(
      'member-ops connection failed — has db/migrations/0126_member_role_separation.sh been applied, ' +
        'and is the password current? The app continues; granting admin will fail until it is fixed.',
      err,
    );
    await pool.end();
    return undefined;
  }

  return createPostgresClient(pool);
}

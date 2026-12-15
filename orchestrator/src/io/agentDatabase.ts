/**
 * @file orchestrator/src/io/agentDatabase.ts
 * @stamp 2026-10-18
 * @architectural-role IO Wrapper — constructs the optional agent SQL Postgres pool
 * @description
 * Block A of docs/agent-sql.md: the second, deliberately separate Postgres identity the agent's
 * own SQL will run as (Block B onwards). dibbler_app keeps resolving provider credentials; the
 * agent role never can (review point 1). Kept out of pluginLoader.ts's PluginDeps on purpose
 * (review point 3): the composition root is the only place this is constructed, so a plugin that
 * did not ask for broad data access can never be handed it.
 *
 * Entirely optional and additive (review point 5): with the two env vars unset the app boots
 * exactly as before; if they are set but the role is missing or the password is wrong, the probe
 * below fails non-fatally and the app is unaffected. The probe (principles.md §11) also proves
 * the connection really lands as the agent role and reports the role-level timeouts that
 * db/migrations/0042_agent_role.sh set — a misconfiguration is logged, never thrown.
 *
 * @api-declaration
 * startAgentDatabase(env?, createPool?) — a PostgresClient for the agent role, or undefined when
 *   disabled or unreachable. createPool is injectable so verify-agent-identity.mjs can pass a
 *   pg-shaped fake instead of a real Pool (docs/verification.md's boundary-fake rule).
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs a pool; opens one probe connection)
 *     state_ownership: []
 *     external_io:     [Postgres (agent role)]
 */

import { Pool } from 'pg';
import { log } from './logger.js';
import { createPostgresClient, type Pool as PoolShape, type PostgresClient } from './postgres.js';

/** What this module needs from a pool: connect() (postgres.ts's Pool shape) for the scoped
 *  client, plus a one-shot query()/end() for the identity probe. A real pg.Pool and the verify
 *  script's fake both satisfy it. */
export interface AgentPool extends PoolShape {
  query(sql: string): Promise<{ rows: Array<Record<string, unknown>> }>;
  end(): Promise<void>;
}

export interface AgentPoolConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  max: number;
  application_name: string;
}

export type AgentPoolFactory = (config: AgentPoolConfig) => AgentPool;

function requireEnv(name: string, env: NodeJS.ProcessEnv): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

export async function startAgentDatabase(
  env: NodeJS.ProcessEnv = process.env,
  createPool: AgentPoolFactory = (config) => new Pool(config),
): Promise<PostgresClient | undefined> {
  const user = env.DIBBLER_PG_AGENT_USER;
  const password = env.DIBBLER_AGENT_APP_PASSWORD;
  if (!user || !password) {
    log.info('agent SQL identity disabled (DIBBLER_PG_AGENT_USER / DIBBLER_AGENT_APP_PASSWORD unset)');
    return undefined;
  }

  const pool = createPool({
    host: requireEnv('DIBBLER_PG_HOST', env),
    port: Number(env.DIBBLER_PG_PORT ?? 5432),
    database: requireEnv('DIBBLER_PG_DATABASE', env),
    user,
    password,
    // Bounded footprint, and a distinct application_name so pg_stat_activity can tell the agent's
    // sessions from the app's without inferring it from the role name.
    max: 3,
    application_name: 'dibbler-agent',
  });

  try {
    const { rows } = await pool.query(
      "select current_user as who, current_setting('statement_timeout') as statement_timeout",
    );
    log.info('agent SQL identity ready (run_sql registered)', {
      user: rows[0]?.who,
      statementTimeout: rows[0]?.statement_timeout,
    });
    return createPostgresClient(pool);
  } catch (err) {
    log.warn('agent SQL identity probe failed; agent SQL stays disabled and the app is unaffected', err);
    await pool.end().catch(() => undefined);
    return undefined;
  }
}

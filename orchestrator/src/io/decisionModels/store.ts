/**
 * @file orchestrator/src/io/decisionModels/store.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — decision_models persistence
 * @description
 * Deployment-wide, non-secret decision rows. A native OpenRouter Decisions row stores provider +
 * model; an llm-connection row stores a stable connection id and may leave model empty to inherit
 * the connection's own model. Credentials are never stored here: both shapes resolve a shared
 * credential at call time. Reads join the connection name so the admin picker can display it.
 *
 * @api-declaration createDecisionModelStore(db) -> DecisionModelStore
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { PostgresClient } from '../postgres.js';
import type {
  DecisionModelInit,
  DecisionModelPatch,
  DecisionModelProfile,
  DecisionModelRow,
  DecisionModelStore,
} from './types.js';

interface DbRow {
  id: string;
  name: string;
  provider: DecisionModelRow['provider'];
  connection_id: string | null;
  connection_name: string | null;
  connection_model: string | null;
  model: string;
  updated_at: string;
}

const SELECT = `select d.id, d.name, d.provider, d.connection_id, d.model, d.updated_at,
  c.name as connection_name, c.model as connection_model
  from decision_models d left join llm_connections c on c.id = d.connection_id`;

function toRow(row: DbRow): DecisionModelRow {
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    connectionId: row.connection_id,
    connectionName: row.connection_name,
    model: row.model || row.connection_model || '',
    updatedAt: row.updated_at,
  };
}

function toProfile(row: DbRow): DecisionModelProfile {
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    connectionId: row.connection_id,
    model: row.model || row.connection_model || '',
  };
}

function name(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error('name must be a non-empty string');
  return value.trim();
}

function shape(provider: DecisionModelRow['provider'], connectionId: string | null, model: string | undefined) {
  if (provider === 'openrouter-decisions') {
    if (connectionId) throw new Error('an openrouter-decisions model does not name a connection');
    return { connectionId: null, model: model?.trim() || 'openai/gpt-6-luna-decisions' };
  }
  if (!connectionId) throw new Error('an llm-connection Decision Model requires a connectionId');
  return { connectionId, model: model?.trim() ?? '' };
}

async function find(db: PostgresClient, id: string): Promise<DbRow | undefined> {
  const rows = await db.withSystemScope((session) => session.query<DbRow>(`${SELECT} where d.id = $1`, [id]));
  return rows[0];
}

export function createDecisionModelStore(db: PostgresClient): DecisionModelStore {
  return {
    async list() {
      const rows = await db.withSystemScope((session) => session.query<DbRow>(`${SELECT} order by d.name`));
      return rows.map(toRow);
    },

    async create(init: DecisionModelInit) {
      const validName = name(init.name);
      const value = shape(init.provider, init.connectionId ?? null, init.model);
      const rows = await db.withSystemScope((session) => session.query<{ id: string }>(
        `insert into decision_models (name, provider, connection_id, model)
         values ($1, $2, $3, $4) returning id`,
        [validName, init.provider, value.connectionId, value.model],
      ));
      const row = await find(db, rows[0]!.id);
      return toRow(row!);
    },

    async update(id: string, patch: DecisionModelPatch) {
      const current = await find(db, id);
      if (!current) return undefined;
      const provider = patch.provider ?? current.provider;
      const connectionId = patch.connectionId !== undefined
        ? patch.connectionId
        : patch.provider !== undefined
          ? null
          : current.connection_id;
      const modelValue = patch.model ?? current.model;
      const value = shape(provider, connectionId, modelValue);

      const sets: string[] = [];
      const values: unknown[] = [];
      const set = (column: string, columnValue: unknown): void => {
        values.push(columnValue);
        sets.push(`${column} = $${values.length}`);
      };
      if (patch.name !== undefined) set('name', name(patch.name));
      if (patch.provider !== undefined) set('provider', patch.provider);
      if (patch.connectionId !== undefined || patch.provider !== undefined) set('connection_id', value.connectionId);
      if (patch.model !== undefined || patch.provider !== undefined) set('model', value.model);
      if (sets.length === 0) return toRow(current);
      sets.push('updated_at = now()');
      values.push(id);
      await db.withSystemScope((session) => session.query(
        `update decision_models set ${sets.join(', ')} where id = $${values.length}`,
        values,
      ));
      const row = await find(db, id);
      return row ? toRow(row) : undefined;
    },

    async remove(id) {
      const rows = await db.withSystemScope((session) => session.query(
        'delete from decision_models where id = $1 returning id',
        [id],
      ));
      return rows.length > 0 ? 'ok' : 'not_found';
    },

    async resolveById(id) {
      const row = await find(db, id);
      return row ? toProfile(row) : undefined;
    },
  };
}

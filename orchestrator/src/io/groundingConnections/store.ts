/**
 * @file orchestrator/src/io/groundingConnections/store.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — named grounding connection Postgres CRUD
 * @description
 * Persistence and resolution for the grounding family. A row carries no key: every kind maps to a
 * shared credential in provider_credentials, resolved here only for a research call. The redacted
 * row reports whether that credential is configured, never its value. is_active is a single
 * default (the partial unique index in 0104 enforces it), and the first row created becomes active
 * in the same INSERT when no active row exists — otherwise an install could create a connection
 * and still have research silently do nothing with no obvious next step.
 *
 * resolveActive() is called per research turn, not cached at boot: editing the row's model or
 * activating a different row takes effect on the next call, with no restart, matching the
 * Connections tab's own "nothing here restarts the process" rule.
 *
 * @api-declaration createGroundingConnectionStore(db, credentials) -> GroundingConnectionStore.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO, credential resolution)
 *     state_ownership: []
 *     external_io:     [Postgres, ProviderCredentialStore]
 */
import type { PostgresClient } from '../postgres.js';
import type { CredentialName, ProviderCredentialStore } from '../providerCredentials.js';
import type {
  GroundingConnectionDbRow,
  GroundingConnectionInit,
  GroundingConnectionKind,
  GroundingConnectionPatch,
  GroundingConnectionProfile,
  GroundingConnectionRow,
  GroundingConnectionStore,
} from './types.js';

const ROW_COLUMNS = `id, name, kind, model, is_active, created_at, updated_at`;

const KINDS: ReadonlySet<GroundingConnectionKind> = new Set(['gemini-grounding', 'exa']);

/** Which shared shared credential authenticates each grounding kind. Adding a provider is a
 *  new entry here plus a migration widening provider_credentials, not a new key store. */
const CREDENTIAL_BY_KIND: Record<GroundingConnectionKind, CredentialName> = {
  'gemini-grounding': 'gemini_api_key',
  exa: 'exa_api_key',
};

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field} must be a non-empty string`);
  return value.trim();
}

function kind(value: unknown): GroundingConnectionKind {
  if (typeof value !== 'string' || !KINDS.has(value as GroundingConnectionKind)) {
    throw new Error('kind must be one of gemini-grounding, exa');
  }
  return value as GroundingConnectionKind;
}

async function readReadiness(credentials: ProviderCredentialStore): Promise<Record<GroundingConnectionKind, boolean>> {
  const summaries = await credentials.list();
  const configured = new Set(summaries.filter((summary) => summary.configured).map((summary) => summary.name));
  return {
    'gemini-grounding': configured.has(CREDENTIAL_BY_KIND['gemini-grounding']),
    exa: configured.has(CREDENTIAL_BY_KIND.exa),
  };
}

function toRow(row: GroundingConnectionDbRow, readiness: Record<GroundingConnectionKind, boolean>): GroundingConnectionRow {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    model: row.model,
    hasApiKey: readiness[row.kind],
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function toProfile(
  row: GroundingConnectionDbRow,
  credentials: ProviderCredentialStore,
): Promise<GroundingConnectionProfile> {
  const apiKey = await credentials.resolve(CREDENTIAL_BY_KIND[row.kind], undefined);
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    model: row.model,
    apiKey: apiKey ?? null,
  };
}

async function one(db: PostgresClient, where: string, value: string): Promise<GroundingConnectionDbRow | undefined> {
  const rows = await db.withSystemScope((session) => session.query<GroundingConnectionDbRow>(
    `select ${ROW_COLUMNS} from grounding_connections where ${where} = $1`,
    [value],
  ));
  return rows[0];
}

export function createGroundingConnectionStore(
  db: PostgresClient,
  credentials: ProviderCredentialStore,
): GroundingConnectionStore {
  return {
    async list() {
      const [rows, readiness] = await Promise.all([
        db.withSystemScope((session) => session.query<GroundingConnectionDbRow>(
          `select ${ROW_COLUMNS} from grounding_connections order by name`,
        )),
        readReadiness(credentials),
      ]);
      return rows.map((row) => toRow(row, readiness));
    },

    async create(init: GroundingConnectionInit) {
      const rows = await db.withSystemScope((session) => session.query<GroundingConnectionDbRow>(
        `insert into grounding_connections (name, kind, model, is_active)
         values ($1, $2, $3, not exists (select 1 from grounding_connections where is_active))
         returning ${ROW_COLUMNS}`,
        [text(init.name, 'name'), kind(init.kind), text(init.model, 'model')],
      ));
      return toRow(rows[0]!, await readReadiness(credentials));
    },

    async update(id: string, patch: GroundingConnectionPatch) {
      const current = await one(db, 'id', id);
      if (!current) return undefined;

      const sets: string[] = [];
      const values: unknown[] = [];
      const set = (column: string, value: unknown): void => {
        values.push(value);
        sets.push(`${column} = $${values.length}`);
      };
      if (patch.name !== undefined) set('name', text(patch.name, 'name'));
      if (patch.kind !== undefined) set('kind', kind(patch.kind));
      if (patch.model !== undefined) set('model', text(patch.model, 'model'));
      if (sets.length === 0) return toRow(current, await readReadiness(credentials));

      sets.push('updated_at = now()');
      values.push(id);
      const rows = await db.withSystemScope((session) => session.query<GroundingConnectionDbRow>(
        `update grounding_connections set ${sets.join(', ')} where id = $${values.length} returning ${ROW_COLUMNS}`,
        values,
      ));
      return rows[0] ? toRow(rows[0], await readReadiness(credentials)) : undefined;
    },

    async remove(id) {
      const rows = await db.withSystemScope((session) => session.query<{ is_active: boolean }>(
        'select is_active from grounding_connections where id = $1',
        [id],
      ));
      if (!rows[0]) return 'not_found';
      if (rows[0].is_active) return 'is_active';
      await db.withSystemScope((session) => session.query('delete from grounding_connections where id = $1', [id]));
      return 'ok';
    },

    async activate(id) {
      return db.withSystemScope(async (session) => {
        const rows = await session.query<{ id: string }>('select id from grounding_connections where id = $1', [id]);
        if (!rows[0]) return false;
        await session.query(
          'update grounding_connections set is_active = false, updated_at = now() where is_active and id != $1',
          [id],
        );
        await session.query('update grounding_connections set is_active = true, updated_at = now() where id = $1', [id]);
        return true;
      });
    },

    async resolveById(id) {
      const row = await one(db, 'id', id);
      return row ? toProfile(row, credentials) : undefined;
    },

    async resolveActive() {
      const rows = await db.withSystemScope((session) => session.query<GroundingConnectionDbRow>(
        `select ${ROW_COLUMNS} from grounding_connections where is_active limit 1`,
      ));
      return rows[0] ? toProfile(rows[0], credentials) : undefined;
    },
  };
}

/**
 * @file orchestrator/src/io/visionConnections/store.ts
 * @stamp 2026-11-30
 * @architectural-role IO Wrapper — named vision-reader connection Postgres CRUD
 * @description
 * Persistence and resolution for the vision family. A row is name + kind + model; every kind maps to
 * a shared credential and a canonical endpoint (policy.ts), resolved here only for a read call. The
 * redacted row reports whether that credential is configured, never its value. is_active is a single
 * default (the partial unique index in 0150 enforces it), and the first row created becomes active in
 * the same INSERT when no active row exists — otherwise an install could create a connection and
 * still have the Vision page read nothing with no obvious next step.
 *
 * resolveById()/resolveActive() are called per read, not cached at boot: editing the row's model,
 * switching kind (say Go's Argon to pay-as-you-go Neon), or activating another row takes effect on
 * the next call with no restart, matching the Connections tab's own "nothing here restarts the
 * process" rule.
 *
 * The resolved profile sets the two OpenCode-specific quirks the text registry sets
 * (rowMapping.ts): the stable `x-opencode-session` header both gateways route on, and
 * `sendsThinkingDisable: false` because Go's Gemini upstream rejects the `thinking` field outright.
 * `supportsVision` is true by construction — the whole table is readers, and a reader that cannot
 * see is a misconfiguration, not a state worth storing.
 *
 * @api-declaration
 * createVisionConnectionStore(db, credentials, opencodeSessionId?) -> VisionConnectionStore.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO, shared-credential resolution)
 *     state_ownership: []
 *     external_io:     [Postgres, ProviderCredentialStore]
 */
import type { PostgresClient } from '../postgres.js';
import type { ProviderCredentialStore } from '../providerCredentials.js';
import {
  CREDENTIAL_BY_KIND,
  isVisionConnectionKind,
  readVisionReadiness,
  resolveVisionSharedKey,
  visionBaseUrlFor,
  visionCatalogBaseUrlFor,
} from './policy.js';
import type {
  VisionConnectionDbRow,
  VisionConnectionInit,
  VisionConnectionKind,
  VisionConnectionPatch,
  VisionConnectionProfile,
  VisionConnectionRow,
  VisionConnectionStore,
} from './types.js';

const ROW_COLUMNS = 'id, name, kind, model, is_active, created_at, updated_at';

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field} must be a non-empty string`);
  return value.trim();
}

function kind(value: unknown): VisionConnectionKind {
  if (!isVisionConnectionKind(value)) {
    throw new Error('kind must be one of opencode-go, opencode, gemini, openrouter');
  }
  return value;
}

function toRow(
  row: VisionConnectionDbRow,
  readiness: Record<VisionConnectionKind, boolean>,
): VisionConnectionRow {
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
  row: VisionConnectionDbRow,
  credentials: ProviderCredentialStore,
  opencodeSessionId?: string,
): Promise<VisionConnectionProfile> {
  const isOpenCode = row.kind === 'opencode-go' || row.kind === 'opencode';
  return {
    connectionId: row.id,
    connectionName: row.name,
    // The two OpenCode gateways speak OpenAI's shape; OpenRouter has its own kind only for
    // provider-routing options this family never sends, so both map to the one adapter.
    kind: row.kind === 'openrouter' ? 'openrouter' : 'openai-compatible',
    model: row.model,
    apiKey: await resolveVisionSharedKey(row.kind, credentials),
    baseUrl: visionBaseUrlFor(row.kind),
    modelsBaseUrl: visionCatalogBaseUrlFor(row.kind),
    ...(isOpenCode && opencodeSessionId ? { headers: { 'x-opencode-session': opencodeSessionId } } : {}),
    // Go's Gemini upstream 503s the whole request when `thinking` is present; the pay-as-you-go
    // gateway accepts its absence too, so one rule covers both. Same value rowMapping.ts applies
    // to an opencode-go text row.
    sendsThinkingDisable: isOpenCode ? false : undefined,
    supportsVision: true,
  };
}

async function one(db: PostgresClient, where: string, value: string): Promise<VisionConnectionDbRow | undefined> {
  const rows = await db.withSystemScope((session) => session.query<VisionConnectionDbRow>(
    `select ${ROW_COLUMNS} from vision_connections where ${where} = $1`,
    [value],
  ));
  return rows[0];
}

export function createVisionConnectionStore(
  db: PostgresClient,
  credentials: ProviderCredentialStore,
  opencodeSessionId?: string,
): VisionConnectionStore {
  return {
    async list() {
      const [rows, readiness] = await Promise.all([
        db.withSystemScope((session) => session.query<VisionConnectionDbRow>(
          `select ${ROW_COLUMNS} from vision_connections order by name`,
        )),
        readVisionReadiness(credentials),
      ]);
      return rows.map((row) => toRow(row, readiness));
    },

    async create(init: VisionConnectionInit) {
      // Validate before opening a transaction: a malformed body is a 400, not a failed statement,
      // and the pool's own failure log would otherwise report every rejected create as an error.
      const name = text(init.name, 'name');
      const kindValue = kind(init.kind);
      const model = text(init.model, 'model');
      const rows = await db.withSystemScope((session) => session.query<VisionConnectionDbRow>(
        `insert into vision_connections (name, kind, model, is_active)
         values ($1, $2, $3, not exists (select 1 from vision_connections where is_active))
         returning ${ROW_COLUMNS}`,
        [name, kindValue, model],
      ));
      return toRow(rows[0]!, await readVisionReadiness(credentials));
    },

    async update(id: string, patch: VisionConnectionPatch) {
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
      if (sets.length === 0) return toRow(current, await readVisionReadiness(credentials));

      sets.push('updated_at = now()');
      values.push(id);
      const rows = await db.withSystemScope((session) => session.query<VisionConnectionDbRow>(
        `update vision_connections set ${sets.join(', ')} where id = $${values.length} returning ${ROW_COLUMNS}`,
        values,
      ));
      return rows[0] ? toRow(rows[0], await readVisionReadiness(credentials)) : undefined;
    },

    async remove(id) {
      const rows = await db.withSystemScope((session) => session.query<{ is_active: boolean }>(
        'select is_active from vision_connections where id = $1',
        [id],
      ));
      if (!rows[0]) return 'not_found';
      if (rows[0].is_active) return 'is_active';
      await db.withSystemScope((session) => session.query('delete from vision_connections where id = $1', [id]));
      return 'ok';
    },

    async activate(id) {
      return db.withSystemScope(async (session) => {
        const rows = await session.query<{ id: string }>('select id from vision_connections where id = $1', [id]);
        if (!rows[0]) return false;
        await session.query(
          'update vision_connections set is_active = false, updated_at = now() where is_active and id != $1',
          [id],
        );
        await session.query('update vision_connections set is_active = true, updated_at = now() where id = $1', [id]);
        return true;
      });
    },

    async resolveById(id) {
      const row = await one(db, 'id', id);
      return row ? toProfile(row, credentials, opencodeSessionId) : undefined;
    },

    async resolveActive() {
      const rows = await db.withSystemScope((session) => session.query<VisionConnectionDbRow>(
        `select ${ROW_COLUMNS} from vision_connections where is_active limit 1`,
      ));
      return rows[0] ? toProfile(rows[0], credentials, opencodeSessionId) : undefined;
    },
  };
}

/** The credential a stored row would resolve, for the Settings table's warning copy. Never the
 *  value — this only names the variable an operator has to set. */
export function visionCredentialNameFor(kind: VisionConnectionKind): string {
  return CREDENTIAL_BY_KIND[kind];
}

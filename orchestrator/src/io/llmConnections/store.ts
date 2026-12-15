/**
 * @file orchestrator/src/io/llmConnections/store.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — named LLM connection Postgres CRUD
 * @description
 * Implements the registry's persistence and runtime resolution. Provider policy and input
 * validation live in siblings; this file only turns validated input into SQL and rows into the
 * two public shapes. Credentials are never returned: list() emits readiness flags, and only
 * resolve*() decrypts/resolves for a server-side call.
 *
 * @api-declaration createLlmConnectionStore(db, cipher, credentials, opencodeSessionId?) -> store.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO, field decryption, shared-credential resolution)
 *     state_ownership: []
 *     external_io:     [Postgres, ProviderCredentialStore]
 */
import type { FieldCipher } from '../fieldCipher.js';
import type { PostgresClient } from '../postgres.js';
import type { ProviderCredentialStore } from '../providerCredentials.js';
import { ROW_COLUMNS, readReadiness, toConnectionProfile, toConnectionRow } from './rowMapping.js';
import { isSharedCredentialKind } from './providerPolicy.js';
import type {
  LlmConnectionDbRow,
  LlmConnectionInit,
  LlmConnectionPatch,
  LlmConnectionRow,
  LlmConnectionStore,
} from './types.js';
import { assertKindSwitchHasCredential, canonicalBaseUrl, validateInit, validatePatch } from './validation.js';

async function copyCiphertext(db: PostgresClient, sourceId: string): Promise<string> {
  const rows = await db.withSystemScope((session) => session.query<{ api_key_ciphertext: string | null }>(
    'select api_key_ciphertext from llm_connections where id = $1',
    [sourceId],
  ));
  if (!rows[0]) throw new Error(`copyApiKeyFrom names unknown connection id "${sourceId}"`);
  if (!rows[0].api_key_ciphertext) throw new Error(`copyApiKeyFrom connection "${sourceId}" has no per-row key to copy`);
  return rows[0].api_key_ciphertext;
}

async function one(db: PostgresClient, where: string, value: string): Promise<LlmConnectionDbRow | undefined> {
  const rows = await db.withSystemScope((session) => session.query<LlmConnectionDbRow>(
    `select ${ROW_COLUMNS} from llm_connections where ${where} = $1`,
    [value],
  ));
  return rows[0];
}

export function createLlmConnectionStore(
  db: PostgresClient,
  cipher: FieldCipher,
  credentials: ProviderCredentialStore,
  opencodeSessionId?: string,
): LlmConnectionStore {
  async function row(rowValue: LlmConnectionDbRow): Promise<LlmConnectionRow> {
    return toConnectionRow(rowValue, await readReadiness(credentials));
  }

  async function profile(rowValue: LlmConnectionDbRow) {
    return toConnectionProfile(rowValue, cipher, credentials, opencodeSessionId);
  }

  return {
    async list() {
      const rows = await db.withSystemScope((session) => session.query<LlmConnectionDbRow>(
        `select ${ROW_COLUMNS} from llm_connections order by name`,
      ));
      const readiness = await readReadiness(credentials);
      return rows.map((rowValue) => toConnectionRow(rowValue, readiness));
    },

    async create(init: LlmConnectionInit) {
      const value = validateInit(init);
      const ciphertext = isSharedCredentialKind(value.kind)
        ? null
        : value.copyApiKeyFrom
          ? await copyCiphertext(db, value.copyApiKeyFrom)
          : cipher.encrypt(value.apiKey!);
      const rows = await db.withSystemScope((session) => session.query<LlmConnectionDbRow>(
        `insert into llm_connections
           (name, kind, model, api_key_ciphertext, base_url, supports_vision,
            provider_order, allow_fallbacks, quantizations, reasoning_history)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         returning ${ROW_COLUMNS}`,
        [
          value.name,
          value.kind,
          value.model,
          ciphertext,
          value.baseUrl,
          value.supportsVision,
          value.providerOrder ? JSON.stringify(value.providerOrder) : null,
          value.allowFallbacks,
          value.quantizations ? JSON.stringify(value.quantizations) : null,
          value.reasoningHistory,
        ],
      ));
      return row(rows[0]!);
    },

    async update(id: string, patch: LlmConnectionPatch) {
      const current = await one(db, 'id', id);
      if (!current) return undefined;
      const value = validatePatch(patch, current.kind);
      const targetKind = value.kind ?? current.kind;
      assertKindSwitchHasCredential(targetKind, current.kind, value);

      const sets: string[] = [];
      const values: unknown[] = [];
      const set = (column: string, columnValue: unknown): void => {
        values.push(columnValue);
        sets.push(`${column} = $${values.length}`);
      };

      if (value.name !== undefined) set('name', value.name);
      if (value.kind !== undefined) set('kind', value.kind);
      if (value.model !== undefined) set('model', value.model);
      if (value.supportsVision !== undefined) set('supports_vision', value.supportsVision);
      if (value.allowFallbacks !== undefined) set('allow_fallbacks', value.allowFallbacks);
      if (value.providerOrder !== undefined) {
        set('provider_order', value.providerOrder ? JSON.stringify(value.providerOrder) : null);
      }
      if (value.quantizations !== undefined) {
        set('quantizations', value.quantizations ? JSON.stringify(value.quantizations) : null);
      }
      if (value.reasoningHistory !== undefined) set('reasoning_history', value.reasoningHistory);

      if (isSharedCredentialKind(targetKind)) {
        if (value.kind !== undefined || value.baseUrl !== undefined) {
          set('api_key_ciphertext', null);
          set('base_url', canonicalBaseUrl(targetKind, value.baseUrl ?? current.base_url));
        }
      } else {
        if (value.copyApiKeyFrom !== undefined) {
          set('api_key_ciphertext', await copyCiphertext(db, value.copyApiKeyFrom));
        } else if (value.apiKey !== undefined) {
          set('api_key_ciphertext', cipher.encrypt(value.apiKey));
        }
        if (value.kind !== undefined || value.baseUrl !== undefined) {
          const baseSource = value.baseUrl !== undefined
            ? value.baseUrl
            : value.kind !== undefined
              ? null
              : current.base_url;
          set('base_url', canonicalBaseUrl(targetKind, baseSource));
        }
      }

      if (sets.length === 0) return row(current);
      sets.push('updated_at = now()');
      values.push(id);
      const rows = await db.withSystemScope((session) => session.query<LlmConnectionDbRow>(
        `update llm_connections set ${sets.join(', ')} where id = $${values.length} returning ${ROW_COLUMNS}`,
        values,
      ));
      return rows[0] ? row(rows[0]) : undefined;
    },

    async remove(id) {
      const rows = await db.withSystemScope((session) => session.query<{ is_active: boolean }>(
        'select is_active from llm_connections where id = $1',
        [id],
      ));
      if (!rows[0]) return 'not_found';
      if (rows[0].is_active) return 'is_active';
      await db.withSystemScope((session) => session.query('delete from llm_connections where id = $1', [id]));
      return 'ok';
    },

    async activate(id) {
      return db.withSystemScope(async (session) => {
        await session.query('update llm_connections set is_active = false, updated_at = now() where is_active and id != $1', [id]);
        const rows = await session.query<{ id: string }>(
          'update llm_connections set is_active = true, updated_at = now() where id = $1 returning id',
          [id],
        );
        return rows.length > 0;
      });
    },

    async resolveById(id) {
      const rowValue = await one(db, 'id', id);
      return rowValue ? profile(rowValue) : undefined;
    },

    async resolveByName(name) {
      const rowValue = await one(db, 'name', name);
      return rowValue ? profile(rowValue) : undefined;
    },

    async resolveActive() {
      const rows = await db.withSystemScope((session) => session.query<LlmConnectionDbRow>(
        `select ${ROW_COLUMNS} from llm_connections where is_active`,
      ));
      return rows[0] ? profile(rows[0]) : undefined;
    },
  };
}

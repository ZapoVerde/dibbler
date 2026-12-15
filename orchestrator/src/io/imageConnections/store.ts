/**
 * @file orchestrator/src/io/imageConnections/store.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — named image-generation connection Postgres CRUD
 * @description
 * Persistence and resolution for the image-generation family. The redacted row never carries a
 * key; only resolve*() decrypts one for a render call. is_active is scoped per purpose, so the
 * partial unique index — not application code — keeps each purpose to one default. Input rules
 * are pure helpers here because this family has no separate policy module yet.
 *
 * @api-declaration createImageConnectionStore(db, cipher) -> ImageConnectionStore.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO, field decryption)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */
import type { FieldCipher } from '../fieldCipher.js';
import type { PostgresClient } from '../postgres.js';
import type {
  ImageConnectionDbRow,
  ImageConnectionInit,
  ImageConnectionPatch,
  ImageConnectionProfile,
  ImageConnectionPurpose,
  ImageConnectionRow,
  ImageConnectionStore,
} from './types.js';

const ROW_COLUMNS = `id, name, kind, model, api_key_ciphertext, base_url, width, height,
  sampling_steps, cfg_scale, sampler_name, purpose, is_active, created_at, updated_at`;

const PURPOSES: ReadonlySet<ImageConnectionPurpose> = new Set(['background', 'portrait', 'bgrm']);

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field} must be a non-empty string`);
  return value.trim();
}

function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${field} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function number(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${field} must be a number between ${min} and ${max}`);
  }
  return value;
}

function baseUrl(kind: string, value: string | null | undefined): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (kind === 'comfyui' && !trimmed) throw new Error('kind "comfyui" requires a baseUrl');
  return trimmed || null;
}

function purpose(value: unknown): ImageConnectionPurpose {
  if (typeof value !== 'string' || !PURPOSES.has(value as ImageConnectionPurpose)) {
    throw new Error('purpose must be one of background, portrait, bgrm');
  }
  return value as ImageConnectionPurpose;
}

function toRow(row: ImageConnectionDbRow): ImageConnectionRow {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    model: row.model,
    baseUrl: row.base_url,
    width: row.width,
    height: row.height,
    samplingSteps: row.sampling_steps,
    cfgScale: Number(row.cfg_scale),
    samplerName: row.sampler_name,
    purpose: row.purpose,
    hasApiKey: Boolean(row.api_key_ciphertext),
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toProfile(row: ImageConnectionDbRow, cipher: FieldCipher): ImageConnectionProfile {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    model: row.model,
    apiKey: row.api_key_ciphertext ? cipher.decrypt(row.api_key_ciphertext) : null,
    baseUrl: row.base_url,
    width: row.width,
    height: row.height,
    samplingSteps: row.sampling_steps,
    cfgScale: Number(row.cfg_scale),
    samplerName: row.sampler_name,
    purpose: row.purpose,
  };
}

async function one(db: PostgresClient, where: string, value: string): Promise<ImageConnectionDbRow | undefined> {
  const rows = await db.withSystemScope((session) => session.query<ImageConnectionDbRow>(
    `select ${ROW_COLUMNS} from image_connections where ${where} = $1`,
    [value],
  ));
  return rows[0];
}

export function createImageConnectionStore(db: PostgresClient, cipher: FieldCipher): ImageConnectionStore {
  return {
    async list() {
      const rows = await db.withSystemScope((session) => session.query<ImageConnectionDbRow>(
        `select ${ROW_COLUMNS} from image_connections order by purpose, name`,
      ));
      return rows.map(toRow);
    },

    async create(init: ImageConnectionInit) {
      const kind = init.kind;
      const needsKey = kind !== 'comfyui';
      if (needsKey && (typeof init.apiKey !== 'string' || init.apiKey === '')) {
        throw new Error(`kind "${kind}" requires an apiKey`);
      }
      const rows = await db.withSystemScope((session) => session.query<ImageConnectionDbRow>(
        `insert into image_connections
           (name, kind, model, api_key_ciphertext, base_url, width, height, sampling_steps,
            cfg_scale, sampler_name, purpose)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         returning ${ROW_COLUMNS}`,
        [
          text(init.name, 'name'),
          kind,
          text(init.model, 'model'),
          needsKey ? cipher.encrypt(init.apiKey!) : null,
          baseUrl(kind, init.baseUrl),
          integer(init.width ?? 1344, 'width', 64, 4096),
          integer(init.height ?? 768, 'height', 64, 4096),
          integer(init.samplingSteps ?? 30, 'samplingSteps', 1, 150),
          number(init.cfgScale ?? 7, 'cfgScale', 0, 30),
          typeof init.samplerName === 'string' && init.samplerName.trim() ? init.samplerName.trim() : null,
          init.purpose === undefined ? 'background' : purpose(init.purpose),
        ],
      ));
      return toRow(rows[0]!);
    },

    async update(id: string, patch: ImageConnectionPatch) {
      const current = await one(db, 'id', id);
      if (!current) return undefined;
      const targetKind = patch.kind ?? current.kind;
      if (targetKind !== 'comfyui' && patch.kind !== undefined && patch.kind !== 'comfyui'
        && current.kind === 'comfyui' && patch.apiKey === undefined) {
        throw new Error(`kind "${targetKind}" needs its own apiKey when leaving comfyui`);
      }

      const sets: string[] = [];
      const values: unknown[] = [];
      const set = (column: string, value: unknown): void => {
        values.push(value);
        sets.push(`${column} = $${values.length}`);
      };
      if (patch.name !== undefined) set('name', text(patch.name, 'name'));
      if (patch.kind !== undefined) set('kind', patch.kind);
      if (patch.model !== undefined) set('model', text(patch.model, 'model'));
      if (patch.apiKey !== undefined) set('api_key_ciphertext', cipher.encrypt(patch.apiKey));
      if (patch.kind === 'comfyui' && current.kind !== 'comfyui') set('api_key_ciphertext', null);
      if (patch.baseUrl !== undefined || patch.kind !== undefined) {
        set('base_url', baseUrl(targetKind, patch.baseUrl ?? current.base_url));
      }
      if (patch.width !== undefined) set('width', integer(patch.width, 'width', 64, 4096));
      if (patch.height !== undefined) set('height', integer(patch.height, 'height', 64, 4096));
      if (patch.samplingSteps !== undefined) set('sampling_steps', integer(patch.samplingSteps, 'samplingSteps', 1, 150));
      if (patch.cfgScale !== undefined) set('cfg_scale', number(patch.cfgScale, 'cfgScale', 0, 30));
      if (patch.samplerName !== undefined) {
        set('sampler_name', patch.samplerName === null || patch.samplerName.trim() === '' ? null : patch.samplerName.trim());
      }
      if (patch.purpose !== undefined) set('purpose', purpose(patch.purpose));
      if (sets.length === 0) return toRow(current);
      sets.push('updated_at = now()');
      values.push(id);
      const rows = await db.withSystemScope((session) => session.query<ImageConnectionDbRow>(
        `update image_connections set ${sets.join(', ')} where id = $${values.length} returning ${ROW_COLUMNS}`,
        values,
      ));
      return rows[0] ? toRow(rows[0]) : undefined;
    },

    async remove(id) {
      const rows = await db.withSystemScope((session) => session.query<{ is_active: boolean }>(
        'select is_active from image_connections where id = $1',
        [id],
      ));
      if (!rows[0]) return 'not_found';
      if (rows[0].is_active) return 'is_active';
      await db.withSystemScope((session) => session.query('delete from image_connections where id = $1', [id]));
      return 'ok';
    },

    async activate(id) {
      return db.withSystemScope(async (session) => {
        const rows = await session.query<{ purpose: ImageConnectionPurpose }>(
          'select purpose from image_connections where id = $1',
          [id],
        );
        if (!rows[0]) return false;
        await session.query(
          'update image_connections set is_active = false, updated_at = now() where purpose = $1 and is_active and id != $2',
          [rows[0].purpose, id],
        );
        await session.query('update image_connections set is_active = true, updated_at = now() where id = $1', [id]);
        return true;
      });
    },

    async resolveById(id) {
      const row = await one(db, 'id', id);
      return row ? toProfile(row, cipher) : undefined;
    },

    async resolveActive(purposeValue: ImageConnectionPurpose = 'background') {
      const rows = await db.withSystemScope((session) => session.query<ImageConnectionDbRow>(
        `select ${ROW_COLUMNS} from image_connections where is_active and purpose = $1`,
        [purposeValue],
      ));
      return rows[0] ? toProfile(rows[0], cipher) : undefined;
    },
  };
}

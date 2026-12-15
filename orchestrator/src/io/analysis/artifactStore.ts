/**
 * @file orchestrator/src/io/analysis/artifactStore.ts
 * @stamp 2026-11-04
 * @architectural-role IO Wrapper — stores and reads Python-sandbox artifacts
 * @description
 * The Python sandbox returns files, not URLs. They land here, scoped to the authenticated user
 * through the same withUserScope RLS transaction every other user table uses. A chat message
 * refers to one by `artifact://<uuid>`; the HTTP layer resolves that to bytes only after
 * authenticate() has already produced a userId, so possession of an id is never enough to read
 * it.
 *
 * Deliberately not the documents git repo: a document is authored content with a title, tags, and
 * a search index. An artifact is a derived output that may be a PNG or a CSV, and it must be
 * deletable by expiry without touching authored content. The two have different lifetimes, so
 * they get different homes.
 *
 * The row stores bytes directly (`bytea`). At household scale — a chart is tens of KB, a CSV a few
 * hundred — this keeps the read path one query and the backup one dump. A future large-artifact
 * producer should move to the documents volume before raising the cap.
 *
 * @api-declaration
 * createArtifactStore(db) — { save, get }
 * save(input) — { artifactId } after insert; enforces the per-file cap
 * get(userId, artifactId) — { filename, mimeType, bytes } or undefined when absent/expired
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres photo)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { PostgresClient } from '../postgres.js';

/** Matches the sandbox's own per-file cap. A chart SVG is ~5–50 KB; a table export can be larger,
 *  but 2 MB is already far past what a chat should inline. */
export const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;

export interface SaveArtifactInput {
  userId: string;
  chatId?: string;
  filename: string;
  mimeType: string;
  bytes: Buffer;
}

export interface StoredArtifact {
  artifactId: string;
  filename: string;
  mimeType: string;
  bytes: Buffer;
}

export interface ArtifactStore {
  save(input: SaveArtifactInput): Promise<{ artifactId: string }>;
  get(userId: string, artifactId: string): Promise<StoredArtifact | undefined>;
}

interface ArtifactRow {
  artifact_id: string;
  filename: string;
  mime_type: string;
  bytes: Buffer;
}

const SAFE_FILENAME = /^[A-Za-z0-9._-]{1,120}$/;

function assertFilename(filename: string): void {
  if (!SAFE_FILENAME.test(filename)) {
    throw new Error('artifact filename must be 1-120 chars of letters, digits, dot, underscore or dash');
  }
}

export function createArtifactStore(db: PostgresClient): ArtifactStore {
  return {
    async save({ userId, chatId, filename, mimeType, bytes }) {
      assertFilename(filename);
      if (bytes.length === 0) throw new Error('artifact is empty');
      if (bytes.length > MAX_ARTIFACT_BYTES) {
        throw new Error(`artifact is ${bytes.length} bytes; the limit is ${MAX_ARTIFACT_BYTES}`);
      }
      return db.withUserScope(userId, async (session) => {
        const rows = await session.query<{ artifact_id: string }>(
          `insert into analysis_artifacts (user_id, chat_id, filename, mime_type, bytes, byte_size)
           values ($1, $2, $3, $4, $5, $6)
           returning artifact_id`,
          [userId, chatId ?? null, filename, mimeType, bytes, bytes.length],
        );
        return { artifactId: rows[0]!.artifact_id };
      });
    },

    async get(userId, artifactId) {
      return db.withUserScope(userId, async (session) => {
        const rows = await session.query<ArtifactRow>(
          `select artifact_id, filename, mime_type, bytes
             from analysis_artifacts
            where artifact_id = $1 and expires_at > now()`,
          [artifactId],
        );
        const row = rows[0];
        if (!row) return undefined;
        return {
          artifactId: row.artifact_id,
          filename: row.filename,
          mimeType: row.mime_type,
          bytes: row.bytes,
        };
      });
    },
  };
}

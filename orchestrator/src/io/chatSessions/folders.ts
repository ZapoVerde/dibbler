/**
 * @file orchestrator/src/io/chatSessions/folders.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — chat folder CRUD
 * @description
 * listFolders/createFolder/updateFolder/deleteFolder, split out of io/chatSessions.ts. Folders are
 * a flat parent_id tree: deleting a folder cascades to child folders, while chats fall back to
 * no-folder via the FK's on delete set null. updateFolder with no recognised key is a read, not a
 * write — it returns the current row so a caller can distinguish "no such folder" from "nothing to
 * change".
 *
 * @api-declaration
 * createFolderSlice(db) -> { listFolders, createFolder, updateFolder, deleteFolder } — the
 *   ChatSessionStore slice.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via db.withUserScope)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession, PostgresClient } from '../postgres.js';
import type { ChatSessionStore, FolderRow } from './types.js';

async function listFoldersQuery(session: DbSession): Promise<FolderRow[]> {
  const rows = await session.query<{ folder_id: string; name: string; parent_id: string | null }>(
    'select folder_id, name, parent_id from folders order by name',
  );
  return rows.map((r) => ({ folderId: r.folder_id, name: r.name, parentId: r.parent_id }));
}

export function createFolderSlice(
  db: PostgresClient,
): Pick<ChatSessionStore, 'listFolders' | 'createFolder' | 'updateFolder' | 'deleteFolder'> {
  return {
    async listFolders(userId) {
      return db.withUserScope(userId, listFoldersQuery);
    },

    async createFolder(userId, init) {
      return db.withUserScope(userId, async (session) => {
        const rows = await session.query<{ folder_id: string; name: string; parent_id: string | null }>(
          'insert into folders (user_id, name, parent_id) values ($1, $2, $3) returning folder_id, name, parent_id',
          [userId, init.name, init.parentId ?? null],
        );
        return { folderId: rows[0]!.folder_id, name: rows[0]!.name, parentId: rows[0]!.parent_id };
      });
    },

    async updateFolder(userId, folderId, patch) {
      return db.withUserScope(userId, async (session) => {
        const sets: string[] = [];
        const params: unknown[] = [folderId];
        if (patch.name !== undefined) {
          params.push(patch.name);
          sets.push(`name = $${params.length}`);
        }
        if (patch.parentId !== undefined) {
          params.push(patch.parentId);
          sets.push(`parent_id = $${params.length}`);
        }
        if (sets.length === 0) {
          const rows = await session.query<{ folder_id: string; name: string; parent_id: string | null }>(
            'select folder_id, name, parent_id from folders where folder_id = $1',
            [folderId],
          );
          return rows[0] ? { folderId: rows[0].folder_id, name: rows[0].name, parentId: rows[0].parent_id } : undefined;
        }
        const rows = await session.query<{ folder_id: string; name: string; parent_id: string | null }>(
          `update folders set ${sets.join(', ')} where folder_id = $1 returning folder_id, name, parent_id`,
          params,
        );
        return rows[0] ? { folderId: rows[0].folder_id, name: rows[0].name, parentId: rows[0].parent_id } : undefined;
      });
    },

    async deleteFolder(userId, folderId) {
      return db.withUserScope(userId, async (session) => {
        const rows = await session.query<{ folder_id: string }>(
          'delete from folders where folder_id = $1 returning folder_id',
          [folderId],
        );
        return rows.length > 0;
      });
    },
  };
}

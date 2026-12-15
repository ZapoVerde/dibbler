/**
 * @file orchestrator/src/server/folderRoutes.ts
 * @stamp 2026-11-19
 * @architectural-role IO Wrapper — the /v1/folders CRUD routes
 * @description
 * The chat sidebar's folder tree: list, create, rename/reparent, delete. A folder is a plain
 * chat grouping, so this module is the thinnest possible layer over ChatSessionStore's folder
 * methods — no derivation, no validation beyond what the request has to satisfy to be written: a
 * name has to be a non-empty string, and a parent_id has to be a string or null. The store decides
 * whether the target is the caller's.
 *
 * A body that is null or not an object is read as {} (chatThemeRoutes.ts's own pattern) rather than
 * dereferenced, so a malformed create is a 400 naming the expected shape instead of a TypeError
 * surfacing as a 500.
 *
 * An unknown folder id is 404 on every mutation and on delete; nothing here creates a folder
 * implicitly.
 *
 * @api-declaration
 * handleFolderRoutes(req, res, deps, userId, url) — GET/POST /v1/folders, POST/DELETE /v1/folders/:id
 *
 * @contract
 *   assertions:
 *     purity:          impure (chat store folder IO)
 *     state_ownership: []
 *     external_io:     [Postgres (via deps.chats)]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ChatSessionStore } from '../io/chatSessions.js';
import { decodePathSegment, readJsonBody, sendJson } from './httpUtils.js';

export interface FolderRouteDeps {
  chats: ChatSessionStore;
}

export async function handleFolderRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  deps: FolderRouteDeps,
  userId: string,
  url: URL,
): Promise<void> {
  const rest = url.pathname.slice('/v1/folders'.length); // '' | '/<id>'

  if (rest === '' || rest === '/') {
    if (req.method === 'GET') {
      sendJson(res, 200, { folders: await deps.chats.listFolders(userId) });
      return;
    }
    if (req.method === 'POST') {
      // No body is a valid create (the sidebar sends {name} and nothing else), so a null or
      // non-object body is read as {} rather than dereferenced — the same read chatThemeRoutes.ts
      // does. A literal `null` body used to throw a TypeError here and surface as a 500.
      const raw = await readJsonBody(req);
      const body = (typeof raw === 'object' && raw !== null ? raw : {}) as { name?: unknown; parent_id?: unknown };
      if (typeof body.name !== 'string' || !body.name.trim()) {
        sendJson(res, 400, { error: 'expected { name: non-empty string, parent_id? }' });
        return;
      }
      if (body.parent_id !== undefined && body.parent_id !== null && typeof body.parent_id !== 'string') {
        sendJson(res, 400, { error: 'expected { name: non-empty string, parent_id?: string | null }' });
        return;
      }
      const folder = await deps.chats.createFolder(userId, {
        name: body.name.trim(),
        parentId: typeof body.parent_id === 'string' ? body.parent_id : undefined,
      });
      sendJson(res, 201, folder);
      return;
    }
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  const folderId = decodePathSegment(rest.slice(1));
  if (folderId === undefined) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }
  if (req.method === 'POST') {
    // A rename/reparent body can legitimately be empty (nothing to change is a read), but a null or
    // non-object one would throw on the first property read — so it becomes {} here.
    const raw = await readJsonBody(req);
    const body = (typeof raw === 'object' && raw !== null ? raw : {}) as { name?: unknown; parent_id?: unknown };
    if (body.name !== undefined && typeof body.name !== 'string') {
      sendJson(res, 400, { error: 'expected { name?: string, parent_id?: string | null }' });
      return;
    }
    // parent_id is written straight into the folders row, so an unchecked value was a pg type error
    // (a 500) rather than a rejected request. Null is meaningful here: it moves the folder to the root.
    if (body.parent_id !== undefined && body.parent_id !== null && typeof body.parent_id !== 'string') {
      sendJson(res, 400, { error: 'expected { name?: string, parent_id?: string | null }' });
      return;
    }
    const updated = await deps.chats.updateFolder(userId, folderId, {
      name: typeof body.name === 'string' ? body.name : undefined,
      parentId: body.parent_id !== undefined ? (body.parent_id as string | null) : undefined,
    });
    if (!updated) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    sendJson(res, 200, updated);
    return;
  }
  if (req.method === 'DELETE') {
    const deleted = await deps.chats.deleteFolder(userId, folderId);
    sendJson(res, deleted ? 200 : 404, deleted ? { deleted: true } : { error: 'not found' });
    return;
  }
  sendJson(res, 404, { error: 'not found' });
}

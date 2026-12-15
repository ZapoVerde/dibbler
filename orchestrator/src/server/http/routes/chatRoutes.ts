/**
 * @file orchestrator/src/server/http/routes/chatRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role Orchestrator — the persisted chat and folder route definitions
 * @description
 * /v1/chats and /v1/folders. Both authenticate the caller once and hand the resolved user_id to
 * server/chatRoutes.ts and server/folderRoutes.ts, which own the semantics. The two prefixes are
 * matched by name list rather than a bare startsWith so that `/v1/chatsx` cannot be read as a chat
 * route.
 *
 * @api-declaration
 * chatRoutes() — /v1/chats* and /v1/folders*
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import { handleChatRoutes } from '../../chatRoutes.js';
import { handleFolderRoutes } from '../../folderRoutes.js';
import { authenticate, sendJson } from '../../httpUtils.js';
import { route, type Route } from './route.js';

export function chatRoutes(): Route[] {
  return [
    route(
      (req) =>
        req.url === '/v1/chats' || req.url?.startsWith('/v1/chats/') || req.url?.startsWith('/v1/chats?'),
      async (req, res, deps) => {
        const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
        if (!userId) {
          sendJson(res, 401, { error: 'missing or unrecognized API key' });
          return;
        }
        await handleChatRoutes(req, res, deps, userId, new URL(req.url, 'http://placeholder'));
      },
    ),
    route(
      (req) =>
        req.url === '/v1/folders' || req.url?.startsWith('/v1/folders/'),
      async (req, res, deps) => {
        const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
        if (!userId) {
          sendJson(res, 401, { error: 'missing or unrecognized API key' });
          return;
        }
        await handleFolderRoutes(req, res, deps, userId, new URL(req.url, 'http://placeholder'));
      },
    ),
  ];
}

/**
 * @file orchestrator/src/server/http/routes/turnControlRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role Orchestrator — status, Stop, the sync completions lane and the durable lane
 * @description
 * The four routes that start, observe or stop a turn, in the order they must be matched:
 * GET /v1/chat/status, POST /v1/chat/completions, POST /v1/chat/abort, then the /v1/chat/turns
 * family. The prefix route has to come after the two exact chat routes or it would swallow them.
 *
 * @api-declaration
 * turnControlRoutes() — /v1/chat/status, /v1/chat/completions, /v1/chat/abort, /v1/chat/turns*
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import { handleChatCompletions } from '../../handleChatCompletions.js';
import {
  handleChatAbortRequest,
  handleChatTurnRoutes,
  handleChatTurnStatus,
} from '../../turnControlRoutes.js';
import { route, type Route } from './route.js';

export function turnControlRoutes(): Route[] {
  return [
    route(
      (req) =>
        req.method === 'GET' && req.url?.startsWith('/v1/chat/status'),
      async (req, res, deps) => {
        await handleChatTurnStatus(req, res, deps);
      },
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/chat/completions',
      async (req, res, deps) => {
        await handleChatCompletions(req, res, deps);
      },
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/chat/abort',
      async (req, res, deps) => {
        await handleChatAbortRequest(req, res, deps);
      },
    ),
    route(
      (req) =>
        req.url === '/v1/chat/turns' || req.url?.startsWith('/v1/chat/turns/') || req.url?.startsWith('/v1/chat/turns?'),
      async (req, res, deps) => {
        await handleChatTurnRoutes(req, res, deps);
      },
    ),
  ];
}

/**
 * @file orchestrator/src/server/http/routes/whatsappRoutes.ts
 * @stamp 2026-11-08
 * @architectural-role Orchestrator — the caller's WhatsApp connection plus the internal ingest door
 * @description
 * /v1/me/whatsapp (GET/POST/DELETE) is user-scoped: the handlers resolve the caller and pass that
 * server-assigned user_id to the bridge, so no body field can name another member. The fourth path
 * is the bridge's own ingest call, authenticated with the shared bridge token rather than a member
 * key — it is not part of the /v1/me family and is listed here only because both directions of the
 * WhatsApp feature belong in one route fragment.
 *
 * @api-declaration
 * whatsappRoutes() — the three /v1/me/whatsapp routes and /v1/internal/whatsapp/ingest
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import {
  handleWhatsappDisconnect,
  handleWhatsappIngest,
  handleWhatsappLink,
  handleWhatsappStatus,
} from '../../whatsappRoutes.js';
import { route, type Route } from './route.js';

function pathOf(url: string): string {
  return url.split('?')[0];
}

export function whatsappRoutes(): Route[] {
  return [
    route(
      (req) => req.method === 'GET' && pathOf(req.url) === '/v1/me/whatsapp',
      handleWhatsappStatus,
    ),
    route(
      (req) => req.method === 'POST' && pathOf(req.url) === '/v1/me/whatsapp/link',
      handleWhatsappLink,
    ),
    route(
      (req) => req.method === 'DELETE' && pathOf(req.url) === '/v1/me/whatsapp',
      handleWhatsappDisconnect,
    ),
    route(
      (req) => req.method === 'POST' && pathOf(req.url) === '/v1/internal/whatsapp/ingest',
      handleWhatsappIngest,
    ),
  ];
}

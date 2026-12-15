/**
 * @file orchestrator/src/server/whatsappRoutes.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — the caller's WhatsApp connection and the bridge's ingest door
 * @description
 * GET    /v1/me/whatsapp            this member's bridge session status
 * POST   /v1/me/whatsapp/link       { phone_number } -> a pairing code to type on the phone
 * DELETE /v1/me/whatsapp            log the session out and remove its auth state
 * POST   /v1/internal/whatsapp/ingest  { user_id, messages } — bridge-to-orchestrator only
 *
 * The three /v1/me routes resolve the caller first; the user_id passed to the bridge is therefore
 * server-assigned, and there is no route that can inspect or disconnect another member's session
 * (principles.md §4). The bridge is one service holding every member's session, but the app
 * never exposes a cross-member view of it.
 *
 * The ingest route is deliberately separate from the user-facing auth: the bridge is trusted
 * first-party infrastructure with its own shared token, and it posts the `user_id` it is archiving
 * for. The token is compared in constant time and the route answers 503 when the operator has not
 * configured one, so an unconfigured deployment cannot quietly accept writes. It runs the same
 * hidden `ingest_whatsapp_messages` tool an external caller would reach, through `invokeTool`, so
 * validation and RLS scoping are identical to every other write.
 *
 * @api-declaration
 * handleWhatsappStatus(req, res, deps)
 * handleWhatsappLink(req, res, deps)
 * handleWhatsappDisconnect(req, res, deps)
 * handleWhatsappIngest(req, res, deps)
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP, bridge network)
 *     state_ownership: []
 *     external_io:     [the whatsapp-bridge service, Postgres via invokeTool]
 */

import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AccessIdentityResolver } from '../io/accessIdentity.js';
import type { PostgresClient } from '../io/postgres.js';
import type { WhatsappBridgeClient } from '../io/whatsappBridge.js';
import { invokeTool } from './openApiToolServer.js';
import type { ToolRegistry } from '../orchestrator/toolRegistry.js';
import type { ApiKeyStore } from './apiKeyStore.js';
import { authenticate, readJsonBody, sendBodyReadError, sendJson } from './httpUtils.js';

export interface WhatsappRouteDeps {
  apiKeys: ApiKeyStore;
  accessIdentity: AccessIdentityResolver;
  whatsappBridge?: WhatsappBridgeClient;
  whatsappBridgeToken?: string;
  db: PostgresClient;
  tools: ToolRegistry;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function tokenMatches(header: string | undefined, expected: string): boolean {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice('Bearer '.length));
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

export async function handleWhatsappStatus(
  req: IncomingMessage,
  res: ServerResponse,
  deps: WhatsappRouteDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }
  if (!deps.whatsappBridge) {
    sendJson(res, 200, {
      available: false,
      state: 'unavailable',
      linkedJid: null,
      lastSeen: null,
      pairingCode: null,
      expiresAt: null,
      reason: 'the WhatsApp bridge is not configured on this deployment',
    });
    return;
  }
  sendJson(res, 200, await deps.whatsappBridge.status(userId));
}

export async function handleWhatsappLink(
  req: IncomingMessage,
  res: ServerResponse,
  deps: WhatsappRouteDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }
  if (!deps.whatsappBridge) {
    sendJson(res, 503, { error: 'the WhatsApp bridge is not configured on this deployment' });
    return;
  }

  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const body = (raw ?? {}) as Record<string, unknown>;
  if (typeof body.phone_number !== 'string' || body.phone_number.trim() === '') {
    sendJson(res, 400, { error: 'expected { phone_number: string }' });
    return;
  }

  try {
    const result = await deps.whatsappBridge.link(userId, body.phone_number);
    if ('alreadyConnected' in result) {
      sendJson(res, 409, { error: 'this account is already connected', linkedJid: result.linkedJid });
      return;
    }
    sendJson(res, 200, result);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
  }
}

export async function handleWhatsappDisconnect(
  req: IncomingMessage,
  res: ServerResponse,
  deps: WhatsappRouteDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }
  if (!deps.whatsappBridge) {
    sendJson(res, 503, { error: 'the WhatsApp bridge is not configured on this deployment' });
    return;
  }
  try {
    sendJson(res, 200, await deps.whatsappBridge.disconnect(userId));
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
  }
}

export async function handleWhatsappIngest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: WhatsappRouteDeps,
): Promise<void> {
  if (!deps.whatsappBridgeToken) {
    sendJson(res, 503, { error: 'the WhatsApp bridge is not configured on this deployment' });
    return;
  }
  if (!tokenMatches(req.headers.authorization, deps.whatsappBridgeToken)) {
    sendJson(res, 401, { error: 'missing or incorrect bridge token' });
    return;
  }

  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const body = (raw ?? {}) as Record<string, unknown>;
  if (typeof body.user_id !== 'string' || !UUID_RE.test(body.user_id)) {
    sendJson(res, 400, { error: 'expected { user_id: uuid, messages: [...] }' });
    return;
  }
  if (!Array.isArray(body.messages)) {
    sendJson(res, 400, { error: 'expected { user_id: uuid, messages: [...] }' });
    return;
  }

  const result = await invokeTool(deps.db, deps.tools, body.user_id, 'ingest_whatsapp_messages', {
    messages: body.messages,
  });
  sendJson(res, result.status, result.body);
}

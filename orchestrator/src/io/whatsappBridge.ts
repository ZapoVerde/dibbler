/**
 * @file orchestrator/src/io/whatsappBridge.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — the app's client for the WhatsApp bridge's control API
 * @description
 * The bridge is one service in the root stack holding one Baileys session per member. This client
 * is how the app creates, inspects and removes *the caller's* session; the user_id in the path is
 * always the one `authenticate()` resolved server-side, never a value from a request body
 * (principles.md §4). There is deliberately no list-all or admin view: a member's connection
 * state is theirs.
 *
 * `status` degrades instead of throwing — an unreachable bridge is reported as
 * `state: 'unavailable'`, because Settings should render a calm "not available" rather than an
 * error banner. `link` and `disconnect` do throw, because those are explicit actions and the caller
 * needs to know they did not happen.
 *
 * @api-declaration
 * WhatsappSessionState, WhatsappStatus, WhatsappLinkResult
 * createWhatsappBridgeClient({ baseUrl, token }) -> WhatsappBridgeClient
 *   .status(userId) -> Promise<WhatsappStatus>
 *   .link(userId, phoneNumber) -> Promise<WhatsappLinkResult>
 *   .disconnect(userId) -> Promise<WhatsappStatus>
 *
 * @contract
 *   assertions:
 *     purity:          impure (network)
 *     state_ownership: []
 *     external_io:     [the whatsapp-bridge service]
 */

import { log } from './logger.js';

export type WhatsappSessionState =
  | 'connected'
  | 'linking'
  | 'disconnected'
  | 'logged_out'
  | 'unavailable';

export interface WhatsappStatus {
  available: boolean;
  state: WhatsappSessionState;
  linkedJid: string | null;
  lastSeen: string | null;
  pairingCode: string | null;
  expiresAt: string | null;
  reason?: string;
}

export type WhatsappLinkResult =
  | { mode: 'code'; code: string; expiresAt: string | null }
  | { alreadyConnected: true; linkedJid: string | null };

export interface WhatsappBridgeClient {
  status(userId: string): Promise<WhatsappStatus>;
  link(userId: string, phoneNumber: string): Promise<WhatsappLinkResult>;
  disconnect(userId: string): Promise<WhatsappStatus>;
}

const TIMEOUT_MS = 15_000;

function unavailable(reason: string): WhatsappStatus {
  return {
    available: false,
    state: 'unavailable',
    linkedJid: null,
    lastSeen: null,
    pairingCode: null,
    expiresAt: null,
    reason,
  };
}

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === 'string') return body.error;
  } catch {
    // fall through to the status text
  }
  return `bridge returned ${response.status}`;
}

export function createWhatsappBridgeClient({
  baseUrl,
  token,
}: {
  baseUrl?: string;
  token?: string;
}): WhatsappBridgeClient {
  const configured = Boolean(baseUrl && token);
  const root = (baseUrl ?? '').replace(/\/+$/, '');

  async function call(path: string, init: RequestInit, timeoutMs = TIMEOUT_MS): Promise<Response> {
    return fetch(`${root}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  return {
    async status(userId) {
      if (!configured) return unavailable('the WhatsApp bridge is not configured on this deployment');
      try {
        const response = await call(`/sessions/${userId}`, { method: 'GET' });
        if (!response.ok) return unavailable(await readError(response));
        const body = (await response.json()) as Omit<WhatsappStatus, 'available'>;
        return { available: true, ...body };
      } catch (err) {
        log.warn(`whatsapp bridge status failed for ${userId}: ${err instanceof Error ? err.message : String(err)}`);
        return unavailable('the WhatsApp bridge is unreachable');
      }
    },

    async link(userId, phoneNumber) {
      if (!configured) throw new Error('the WhatsApp bridge is not configured on this deployment');
      // The bridge waits for WhatsApp's QR-ready signal before asking for a code, which is a
      // multi-second handshake; the generic 15s timeout is too tight for this one call.
      const response = await call(
        `/sessions/${userId}/link`,
        { method: 'POST', body: JSON.stringify({ phone_number: phoneNumber }) },
        45_000,
      );
      if (response.status === 409) {
        const body = (await response.json()) as { linkedJid?: string | null };
        return { alreadyConnected: true, linkedJid: body.linkedJid ?? null };
      }
      if (!response.ok) throw new Error(await readError(response));
      const body = (await response.json()) as { code?: unknown; expiresAt?: unknown };
      if (typeof body.code !== 'string' || body.code.trim() === '') {
        throw new Error('the WhatsApp bridge did not return a pairing code');
      }
      return {
        mode: 'code',
        code: body.code,
        expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : null,
      };
    },

    async disconnect(userId) {
      if (!configured) throw new Error('the WhatsApp bridge is not configured on this deployment');
      const response = await call(`/sessions/${userId}`, { method: 'DELETE' });
      if (!response.ok) throw new Error(await readError(response));
      return {
        available: true,
        state: 'disconnected',
        linkedJid: null,
        lastSeen: null,
        pairingCode: null,
        expiresAt: null,
      };
    },
  };
}

/**
 * @file orchestrator/src/io/gmail/transport.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the Gmail token cache and authenticated request seam
 * @description
 * Everything the Gmail connector needs to talk to Google, moved verbatim out of io/gmail.ts when
 * that file outgrew the §10 budget. It exchanges the stored refresh token for an access token,
 * caches that token with a 60-second expiry skew for the life of the transport instance, and
 * performs authenticated GET/POST calls against the Gmail API. No endpoint in here contains
 * message or label logic; that belongs to client.ts.
 *
 * A separate OAuth grant from Google Calendar (google_gmail_refresh_token) so a Gmail failure can
 * never take calendar sync down with it. Scopes are fixed by the OAuth grant, not per request.
 *
 * `mapWithConcurrency` lives here rather than in model.ts even though it is generic: it is the
 * fan-out gate for Gmail's one-request-per-message metadata shape, and the reason for its limit
 * (Undici's pool and Gmail's per-user connection limits dislike 50 simultaneous requests from a
 * household container) is transport policy, not a pure data transform. model.ts stays strictly
 * input-in/derived-out.
 *
 * @api-declaration
 * createGmailTransport(config: GmailClientConfig) -> GmailTransport
 *   .getAccessToken() -> string — cached until 60s before expiry
 *   .apiFetch(path, init?) -> Response — adds the bearer token, throws on non-2xx
 * mapWithConcurrency(items, limit, fn) -> R[] — same order as the input, at most `limit` in flight
 *
 * @contract
 *   assertions:
 *     purity:          impure (network calls to Google)
 *     state_ownership: [the cached access token + its expiry, per transport instance]
 *     external_io:     [Google's OAuth token endpoint, the Gmail API]
 */

import { fetchWithRetry } from '../httpRetry.js';
import type { GmailClientConfig } from './types.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const EXPIRY_SKEW_MS = 60_000;

interface TokenPayload {
  access_token: string;
  expires_in: number;
}

async function requestToken(body: Record<string, string>): Promise<TokenPayload> {
  const response = await fetchWithRetry(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Google OAuth token endpoint error ${response.status}: ${errorBody}`);
  }
  return response.json() as Promise<TokenPayload>;
}

export interface GmailTransport {
  getAccessToken(): Promise<string>;
  apiFetch(path: string, init?: RequestInit): Promise<Response>;
}

export function createGmailTransport(config: GmailClientConfig): GmailTransport {
  const { clientId, clientSecret, refreshToken } = config;

  let cachedAccessToken: string | undefined;
  let cachedExpiresAt = 0;

  async function getAccessToken(): Promise<string> {
    if (cachedAccessToken && Date.now() < cachedExpiresAt - EXPIRY_SKEW_MS) return cachedAccessToken;
    const payload = await requestToken({
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
    });
    cachedAccessToken = payload.access_token;
    cachedExpiresAt = Date.now() + payload.expires_in * 1000;
    return cachedAccessToken;
  }

  async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
    const accessToken = await getAccessToken();
    const response = await fetchWithRetry(`${API_BASE}${path}`, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) {
      const errorBody = await response.text();
      throw new Error(`Gmail API error ${response.status}: ${errorBody.slice(0, 500)}`);
    }
    return response;
  }

  return { getAccessToken, apiFetch };
}

/** Small concurrency gate for Gmail's one-request-per-message metadata shape. Undici's pool and
 *  Gmail's per-user connection limits do not appreciate 50 simultaneous requests from a
 *  household container; 5 at a time is fast enough and much less flaky. */
export async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

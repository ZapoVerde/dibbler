/**
 * @file orchestrator/src/io/googleOAuth.ts
 * @stamp 2026-11-22
 * @architectural-role IO Wrapper — the token half of every Google OAuth integration
 * @description
 * The refresh-token dance is identical for Gmail, Calendar and Drive: exchange a one-shot
 * authorization code for a long-lived refresh token during "Connect", then mint a short-lived
 * access token from that refresh token before each API call. Calendar had its own copy of this;
 * Drive would have been the second, and the third copy is where a fix stops being applied
 * everywhere. So the token plumbing lives here once and each API client keeps only its own
 * endpoint shape.
 *
 * `createGoogleAccessTokenProvider` caches the access token in a closure and refreshes it only
 * when it is within EXPIRY_SKEW_MS of expiry. The provider is per client instance; the resolver
 * (io/userIntegrations.ts) owns the instance cache and rebuilds it when the stored refresh token
 * or the deployment OAuth app changes.
 *
 * A refresh failure is not swallowed into `undefined`: a revoked grant (`invalid_grant`) or a
 * deleted client must surface as a clear reconnection error, because the only useful next action
 * is for the member to connect again.
 *
 * @api-declaration
 * GoogleTokenResult — { accessToken, refreshToken, expiresAt }
 * exchangeAuthCode(code, redirectUri, clientId, clientSecret) -> GoogleTokenResult
 * createGoogleAccessTokenProvider({ clientId, clientSecret, refreshToken }) -> () => Promise<string>
 *
 * @contract
 *   assertions:
 *     purity:          impure (network calls)
 *     state_ownership: [the cached access token + expiry, per provider instance]
 *     external_io:     [Google's OAuth token endpoint]
 */

import { fetchWithRetry } from './httpRetry.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const EXPIRY_SKEW_MS = 60_000;

export interface GoogleTokenResult {
  accessToken: string;
  refreshToken: string | undefined;
  expiresAt: number; // epoch ms
}

interface TokenPayload {
  access_token: string;
  refresh_token?: string;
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

/** The one-shot half of the dance, used by the callback route after Google redirects back. */
export async function exchangeAuthCode(
  code: string,
  redirectUri: string,
  clientId: string,
  clientSecret: string,
): Promise<GoogleTokenResult> {
  const payload = await requestToken({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    expiresAt: Date.now() + payload.expires_in * 1000,
  };
}

export interface GoogleAccessTokenConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

/** A cached access-token source for one Google grant. */
export function createGoogleAccessTokenProvider(
  config: GoogleAccessTokenConfig,
): () => Promise<string> {
  let cached: { token: string; expiresAt: number } | undefined;

  return async function accessToken(): Promise<string> {
    if (cached && cached.expiresAt - EXPIRY_SKEW_MS > Date.now()) return cached.token;

    let payload: TokenPayload;
    try {
      payload = await requestToken({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: config.refreshToken,
        grant_type: 'refresh_token',
      });
    } catch (err) {
      // A revoked or expired grant is the member's to fix, not a transient fault. Say so rather
      // than letting the raw token-endpoint body look like a bug in the feature using it.
      throw new Error(
        'Google sign-in has expired or was revoked for this account — reconnect the integration ' +
          `from Settings. (${err instanceof Error ? err.message : String(err)})`,
      );
    }

    cached = {
      token: payload.access_token,
      expiresAt: Date.now() + payload.expires_in * 1000,
    };
    return cached.token;
  };
}

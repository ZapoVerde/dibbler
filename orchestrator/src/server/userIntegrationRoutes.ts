/**
 * @file orchestrator/src/server/userIntegrationRoutes.ts
 * @stamp 2026-11-22
 * @architectural-role IO Wrapper — a member's own Gmail / Google Calendar / Google Drive / Notion connections
 * @description
 * GET    /v1/me/integrations                       what this member has connected
 * GET    /v1/me/integrations/:kind/auth-url        Google consent URL (kind: gmail | calendar | drive)
 * POST   /v1/me/integrations/notion                { token?, dataSourceId? }
 * DELETE /v1/me/integrations/:kind                 disconnect (gmail | calendar | drive | notion)
 * GET    /v1/admin/google-{gmail,calendar,drive}/callback  Google's redirect, verified by signed state
 *
 * User-scoped, never admin-gated. A member can only ever read or replace their *own* row: the
 * caller is resolved from the request (bearer key or Access identity) and passed to the store,
 * whose RLS policy enforces the same boundary in Postgres. There is deliberately no route that
 * lets an admin inspect or replace another member's integration token.
 *
 * The callbacks are the one exception to authentication, because Google's redirect is a plain
 * browser GET. The signed state (io/oauthState.ts) carries the initiating member and is verified
 * before the code is exchanged, so a callback can only write a token for the member who started
 * that flow. The redirect URI paths are unchanged from the admin-era flow so the Google Cloud
 * console needs no edit.
 *
 * @api-declaration
 * handleMyIntegrationsGet(res, deps, userId)
 * handleGoogleIntegrationAuthUrl(res, deps, userId, kind)
 * handleGoogleIntegrationCallback(req, res, deps)
 * handleNotionIntegrationSet(req, res, deps, userId)
 * handleIntegrationDisconnect(res, deps, userId, kind)
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, Google token exchange, redirects)
 *     state_ownership: []
 *     external_io:     [Postgres, Google OAuth token endpoint, Gmail profile read]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { createGmailClient } from '../io/gmail.js';
import { exchangeAuthCode } from '../io/googleCalendar.js';
import { createGoogleDriveClient } from '../io/googleDrive.js';
import { log } from '../io/logger.js';
import type { OAuthStateSigner } from '../io/oauthState.js';
import type { OrchestratorSettingsStore } from '../io/orchestratorSettings.js';
import type { ProviderCredentialStore } from '../io/providerCredentials.js';
import type { UserCredentialStore } from '../io/userCredentials.js';
import type { UserIntegrationSettingsStore } from '../io/userIntegrationSettings.js';
import { buildGoogleAuthUrl, buildGoogleDriveAuthUrl, buildGoogleGmailAuthUrl } from './adminServer.js';
import type { AccessIdentityResolver } from '../io/accessIdentity.js';
import type { ApiKeyStore } from './apiKeyStore.js';
import { readJsonBody, sendBodyReadError, sendJson } from './httpUtils.js';

export type GoogleIntegrationKind = 'gmail' | 'calendar' | 'drive';
export type IntegrationKind = GoogleIntegrationKind | 'notion';

export interface UserIntegrationRouteDeps {
  apiKeys: ApiKeyStore;
  accessIdentity: AccessIdentityResolver;
  settings: OrchestratorSettingsStore;
  credentials: ProviderCredentialStore;
  userCredentials: UserCredentialStore;
  userIntegrationSettings: UserIntegrationSettingsStore;
  oauthState: OAuthStateSigner;
  publicBaseUrl?: string;
  port: number;
}

const CALLBACK_PATH: Record<GoogleIntegrationKind, string> = {
  gmail: '/v1/admin/google-gmail/callback',
  calendar: '/v1/admin/google-calendar/callback',
  drive: '/v1/admin/google-drive/callback',
};

function redirectUri(deps: UserIntegrationRouteDeps, kind: GoogleIntegrationKind): string {
  return `${deps.publicBaseUrl ?? `http://localhost:${deps.port}`}${CALLBACK_PATH[kind]}`;
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(302, { location });
  res.end();
}

function isGoogleKind(value: string): value is GoogleIntegrationKind {
  return value === 'gmail' || value === 'calendar' || value === 'drive';
}

function isIntegrationKind(value: string): value is IntegrationKind {
  return isGoogleKind(value) || value === 'notion';
}

export async function handleMyIntegrationsGet(
  res: ServerResponse,
  deps: UserIntegrationRouteDeps,
  userId: string,
): Promise<void> {
  const [credentials, integrationSettings, clientId] = await Promise.all([
    deps.userCredentials.list(userId),
    deps.userIntegrationSettings.list(userId),
    deps.settings.get('google_calendar_client_id'),
  ]);
  const byName = new Map(credentials.map((credential) => [credential.name, credential]));
  const setting = (key: string) => integrationSettings.find((entry) => entry.key === key)?.value ?? null;
  const gmail = byName.get('google_gmail_refresh_token');
  const calendar = byName.get('google_calendar_refresh_token');
  const drive = byName.get('google_drive_refresh_token');
  const notion = byName.get('notion_token');

  sendJson(res, 200, {
    googleAppConfigured: Boolean(clientId),
    gmail: { connected: gmail?.configured === true, label: gmail?.label ?? null },
    calendar: { connected: calendar?.configured === true, calendarId: setting('google_calendar_id') ?? 'primary' },
    // The address (or display name) is a non-secret label so the panel can say which Drive is
    // linked without reading a file. The token itself is never returned.
    drive: { connected: drive?.configured === true, label: drive?.label ?? null },
    notion: { connected: notion?.configured === true, dataSourceId: setting('notion_lists_data_source_id') },
  });
}

export async function handleGoogleIntegrationAuthUrl(
  res: ServerResponse,
  deps: UserIntegrationRouteDeps,
  userId: string,
  kind: GoogleIntegrationKind,
): Promise<void> {
  const clientId = await deps.settings.get('google_calendar_client_id');
  if (!clientId) {
    sendJson(res, 400, { error: 'the Google OAuth client id is not configured — ask an admin to set it in Settings → Integrations' });
    return;
  }
  const state = deps.oauthState.mint({ userId, kind });
  const uri = redirectUri(deps, kind);
  const url = kind === 'gmail'
    ? buildGoogleGmailAuthUrl(clientId, uri, state)
    : kind === 'drive'
      ? buildGoogleDriveAuthUrl(clientId, uri, state)
      : buildGoogleAuthUrl(clientId, uri, state);
  sendJson(res, 200, { url });
}

/** All Google callbacks. The state decides whose token is written; the path only decides which
 *  credential it becomes. A state minted for another flow is rejected rather than guessed at. */
export async function handleGoogleIntegrationCallback(
  req: IncomingMessage,
  res: ServerResponse,
  deps: UserIntegrationRouteDeps,
): Promise<void> {
  const url = new URL(req.url ?? '', 'http://placeholder');
  const kind = (Object.keys(CALLBACK_PATH) as GoogleIntegrationKind[]).find(
    (candidate) => CALLBACK_PATH[candidate] === url.pathname,
  );
  if (!kind) {
    sendJson(res, 404, { error: 'unknown Google callback' });
    return;
  }
  const flag = `google_${kind}`;
  const code = url.searchParams.get('code') ?? undefined;
  const verified = deps.oauthState.verify(url.searchParams.get('state') ?? undefined);

  if (!verified || verified.kind !== kind) {
    sendJson(res, 400, { error: 'missing or invalid oauth state — restart the connection from Settings' });
    return;
  }
  if (!code) {
    redirect(res, `/?${flag}=denied`);
    return;
  }

  try {
    const [clientId, clientSecret] = await Promise.all([
      deps.settings.get('google_calendar_client_id'),
      deps.credentials.resolve('google_calendar_client_secret', undefined),
    ]);
    if (!clientId || !clientSecret) throw new Error('Google OAuth client id/secret are not configured');

    const tokens = await exchangeAuthCode(code, redirectUri(deps, kind), clientId, clientSecret);
    if (!tokens.refreshToken) {
      throw new Error('Google did not return a refresh token — revoke Dibbler in the Google account and reconnect');
    }

    if (kind === 'gmail') {
      // The address is a non-secret label so the panel can say which mailbox is linked; a failure
      // to read it must not lose the grant we just received.
      let label: string | undefined;
      try {
        const client = createGmailClient({
          clientId,
          clientSecret,
          refreshToken: tokens.refreshToken,
        });
        label = (await client?.getProfile())?.emailAddress;
      } catch (err) {
        log.warn('gmail: connected but could not read the mailbox address for the label', err);
      }
      await deps.userCredentials.set(verified.userId, 'google_gmail_refresh_token', tokens.refreshToken, label);
    } else if (kind === 'calendar') {
      await deps.userCredentials.set(verified.userId, 'google_calendar_refresh_token', tokens.refreshToken);
      // A new grant starts a fresh sync; a stale token would resume from the wrong cursor.
      await deps.userIntegrationSettings.delete(verified.userId, 'google_calendar_sync_token');
    } else {
      // The Drive account address is a label, not a secret: it lets the panel say whose drive is
      // linked without exposing the grant. A failed read must not discard the token we just got.
      let label: string | undefined;
      try {
        const client = createGoogleDriveClient({
          clientId,
          clientSecret,
          refreshToken: tokens.refreshToken,
        });
        label = (await client?.getAbout())?.emailAddress ?? undefined;
      } catch (err) {
        log.warn('google drive: connected but could not read the account address for the label', err);
      }
      await deps.userCredentials.set(verified.userId, 'google_drive_refresh_token', tokens.refreshToken, label);
    }
  } catch (err) {
    log.error(`Google ${kind} OAuth exchange failed`, err);
    redirect(res, `/?${flag}=error`);
    return;
  }

  redirect(res, `/?${flag}=connected`);
}

export async function handleNotionIntegrationSet(
  req: IncomingMessage,
  res: ServerResponse,
  deps: UserIntegrationRouteDeps,
  userId: string,
): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const body = (raw ?? {}) as Record<string, unknown>;
  const token = typeof body.token === 'string' ? body.token.trim() : undefined;
  const dataSourceId = typeof body.dataSourceId === 'string' ? body.dataSourceId.trim() : undefined;
  if (!token && !dataSourceId) {
    sendJson(res, 400, { error: 'expected at least one of { token?, dataSourceId? }' });
    return;
  }
  if (token !== undefined) {
    if (!token) {
      sendJson(res, 400, { error: 'token must be a non-empty string' });
      return;
    }
    await deps.userCredentials.set(userId, 'notion_token', token);
  }
  if (dataSourceId !== undefined) {
    if (!dataSourceId) {
      sendJson(res, 400, { error: 'dataSourceId must be a non-empty string' });
      return;
    }
    await deps.userIntegrationSettings.set(userId, 'notion_lists_data_source_id', dataSourceId);
  }
  sendJson(res, 200, { status: 'saved' });
}

export async function handleIntegrationDisconnect(
  res: ServerResponse,
  deps: UserIntegrationRouteDeps,
  userId: string,
  kind: IntegrationKind,
): Promise<void> {
  if (kind === 'gmail') {
    await deps.userCredentials.delete(userId, 'google_gmail_refresh_token');
  } else if (kind === 'calendar') {
    await deps.userCredentials.delete(userId, 'google_calendar_refresh_token');
    await deps.userIntegrationSettings.delete(userId, 'google_calendar_sync_token');
  } else if (kind === 'drive') {
    await deps.userCredentials.delete(userId, 'google_drive_refresh_token');
    await deps.userIntegrationSettings.delete(userId, 'google_drive_write_enabled');
  } else {
    await deps.userCredentials.delete(userId, 'notion_token');
    await deps.userIntegrationSettings.delete(userId, 'notion_lists_data_source_id');
  }
  sendJson(res, 200, { status: 'disconnected' });
}

export { isGoogleKind, isIntegrationKind };

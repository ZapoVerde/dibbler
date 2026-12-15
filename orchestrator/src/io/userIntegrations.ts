/**
 * @file orchestrator/src/io/userIntegrations.ts
 * @stamp 2026-11-07
 * @architectural-role IO Wrapper — per-user integration clients
 * @description
 * Resolves a member's own Gmail / Google Calendar / Google Drive client from their own encrypted
 * credential, using the deployment OAuth app (client id/secret) only as application configuration.
 *
 * Notion is deliberately NOT here any more. It used to be, and that was the wrong direction: this is
 * a core resolver, and Notion is an add-on's provider (plugins/notion), so core would have carried a
 * per-member client for a package that may not be installed. The package builds its own resolver
 * from the same two core stores; the only thing core still knows about Notion is that
 * `notion_token` is a per-member credential, which is what `GET /v1/me/integrations` reports.
 *
 * This replaces the single boot-time client that made one person's mailbox and calendar reachable
 * by everyone. There is deliberately no household fallback: no token for this member means the
 * integration is not connected *for them*, never "use the owner's". That is the whole point of
 * db/migrations/0099_user_integrations.sql.
 *
 * Clients cache their short-lived access token internally, so a new instance per tool call would
 * mean a token exchange per call. The cache is keyed by the credential row's updated_at, the
 * non-secret config it was built with, and the deployment OAuth app identity, so re-connecting,
 * disconnecting, or rotating the client id/secret invalidates it on the next resolution without a
 * process restart. That last part is what lets the Google Calendar settings route stop restarting.
 *
 * @api-declaration
 * UserIntegrationResolver
 *   .gmail(userId) -> Promise<GmailClient | undefined>
 *   .googleCalendar(userId) -> Promise<GoogleCalendarClient | undefined>
 *   .googleDrive(userId) -> Promise<GoogleDriveClient | undefined>
 * createUserIntegrationResolver(deps) -> UserIntegrationResolver
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads, decryption)
 *     state_ownership: [per-user client caches]
 *     external_io:     [Postgres]
 */

import { createHash } from 'node:crypto';
import type { OrchestratorSettingsStore } from './orchestratorSettings.js';
import type { ProviderCredentialStore } from './providerCredentials.js';
import type { UserCredentialStore } from './userCredentials.js';
import type { UserIntegrationSettingsStore } from './userIntegrationSettings.js';
import { createGmailClient, type GmailClient } from './gmail.js';
import { createGoogleCalendarClient, type GoogleCalendarClient } from './googleCalendar.js';
import { createGoogleDriveClient, type GoogleDriveClient } from './googleDrive.js';

export interface UserIntegrationResolver {
  gmail(userId: string): Promise<GmailClient | undefined>;
  googleCalendar(userId: string): Promise<GoogleCalendarClient | undefined>;
  googleDrive(userId: string): Promise<GoogleDriveClient | undefined>;
}

export interface UserIntegrationResolverDeps {
  credentials: ProviderCredentialStore;
  settings: OrchestratorSettingsStore;
  userCredentials: UserCredentialStore;
  userIntegrationSettings: UserIntegrationSettingsStore;
}

interface Cached<T> {
  stamp: string;
  client: T;
}

export function createUserIntegrationResolver(deps: UserIntegrationResolverDeps): UserIntegrationResolver {
  const gmailCache = new Map<string, Cached<GmailClient>>();
  const calendarCache = new Map<string, Cached<GoogleCalendarClient>>();
  const driveCache = new Map<string, Cached<GoogleDriveClient>>();

  /** The deployment OAuth app — identifies the application, not a person. */
  async function googleApp(): Promise<{ clientId: string | undefined; clientSecret: string | undefined }> {
    const [clientId, clientSecret] = await Promise.all([
      deps.settings.get('google_calendar_client_id'),
      deps.credentials.resolve('google_calendar_client_secret', undefined),
    ]);
    return { clientId: clientId ?? undefined, clientSecret };
  }

  /** A cache key for the app, never the secret itself. A hash is enough to notice a rotation
   *  without putting the plaintext into a string that could end up in a log or a heap dump. */
  function appStamp(app: { clientId: string | undefined; clientSecret: string | undefined }): string {
    const secret = app.clientSecret
      ? createHash('sha256').update(app.clientSecret).digest('hex').slice(0, 12)
      : '';
    return `${app.clientId ?? ''}:${secret}`;
  }

  return {
    async gmail(userId) {
      const credential = await deps.userCredentials.resolveWithMeta(userId, 'google_gmail_refresh_token');
      if (!credential) {
        gmailCache.delete(userId);
        return undefined;
      }
      const app = await googleApp();
      const stamp = `${credential.updatedAt}:${appStamp(app)}`;
      const cached = gmailCache.get(userId);
      if (cached?.stamp === stamp) return cached.client;

      const client = createGmailClient({
        clientId: app.clientId,
        clientSecret: app.clientSecret,
        refreshToken: credential.value,
      });
      if (!client) return undefined;
      gmailCache.set(userId, { stamp, client });
      return client;
    },

    async googleCalendar(userId) {
      const [credential, calendarId] = await Promise.all([
        deps.userCredentials.resolveWithMeta(userId, 'google_calendar_refresh_token'),
        deps.userIntegrationSettings.get(userId, 'google_calendar_id'),
      ]);
      if (!credential) {
        calendarCache.delete(userId);
        return undefined;
      }
      const resolvedCalendarId = calendarId ?? 'primary';
      const app = await googleApp();
      const stamp = `${credential.updatedAt}:${resolvedCalendarId}:${appStamp(app)}`;
      const cached = calendarCache.get(userId);
      if (cached?.stamp === stamp) return cached.client;

      const client = createGoogleCalendarClient({
        clientId: app.clientId,
        clientSecret: app.clientSecret,
        refreshToken: credential.value,
        calendarId: resolvedCalendarId,
      });
      if (!client) return undefined;
      calendarCache.set(userId, { stamp, client });
      return client;
    },

    async googleDrive(userId) {
      const credential = await deps.userCredentials.resolveWithMeta(userId, 'google_drive_refresh_token');
      if (!credential) {
        driveCache.delete(userId);
        return undefined;
      }
      const app = await googleApp();
      const stamp = `${credential.updatedAt}:${appStamp(app)}`;
      const cached = driveCache.get(userId);
      if (cached?.stamp === stamp) return cached.client;

      if (!app.clientId || !app.clientSecret) return undefined;
      const client = createGoogleDriveClient({
        clientId: app.clientId,
        clientSecret: app.clientSecret,
        refreshToken: credential.value,
      });
      if (!client) return undefined;
      driveCache.set(userId, { stamp, client });
      return client;
    },
  };
}

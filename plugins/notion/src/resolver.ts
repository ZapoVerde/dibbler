/**
 * @file plugins/notion/src/resolver.ts
 * @stamp 2026-11-11
 * @architectural-role IO Wrapper — one Notion client per member, from that member's own credential
 * @description
 * The client used to be constructed by core's `io/userIntegrations.ts`, which meant core held a
 * Notion-specific resolver for a package's provider. It lives here now: this package reads the two
 * values it needs from core's stores (`user_credentials` for the token,
 * `user_integration_settings` for the data source id) and builds the client itself.
 *
 * Per member, never household-wide — that is the whole point of 0099. No token for this member
 * means Notion is not connected *for them*, never "use the owner's". Caching is keyed by the
 * credential row's `updated_at` plus the data-source id, so reconnecting or switching data sources
 * invalidates on the next resolution without a restart (the behaviour core's resolver had).
 *
 * @api-declaration
 * NotionResolverDeps — the two core stores this reads
 * createNotionResolver(deps) -> { notion(userId), dataSourceId(userId) }
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads, decryption, client construction)
 *     state_ownership: [the per-member client cache]
 *     external_io:     [Postgres]
 */

import type { UserCredentialStore } from '@dibbler/orchestrator/user-credentials';
import type { UserIntegrationSettingsStore } from '@dibbler/orchestrator/user-integration-settings';
import { createNotionClient, type NotionClient } from './client.js';

export interface NotionResolverDeps {
  userCredentials: UserCredentialStore;
  userIntegrationSettings: UserIntegrationSettingsStore;
}

export interface NotionResolver {
  notion(userId: string): Promise<NotionClient | undefined>;
  dataSourceId(userId: string): Promise<string | undefined>;
}

export function createNotionResolver(deps: NotionResolverDeps): NotionResolver {
  const cache = new Map<string, { stamp: string; client: NotionClient }>();

  return {
    async dataSourceId(userId) {
      return deps.userIntegrationSettings.get(userId, 'notion_lists_data_source_id');
    },

    async notion(userId) {
      const [credential, dataSourceId] = await Promise.all([
        deps.userCredentials.resolveWithMeta(userId, 'notion_token'),
        deps.userIntegrationSettings.get(userId, 'notion_lists_data_source_id'),
      ]);
      if (!credential || !dataSourceId) {
        cache.delete(userId);
        return undefined;
      }
      const stamp = `${credential.updatedAt}:${dataSourceId}`;
      const cached = cache.get(userId);
      if (cached?.stamp === stamp) return cached.client;

      const client = createNotionClient({
        ...process.env,
        DIBBLER_NOTION_TOKEN: credential.value,
        DIBBLER_NOTION_OWNER_USER_ID: userId,
        DIBBLER_NOTION_LISTS_DATA_SOURCE_ID: dataSourceId,
      });
      if (!client) return undefined;
      cache.set(userId, { stamp, client });
      return client;
    },
  };
}

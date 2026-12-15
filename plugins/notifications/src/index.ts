/**
 * @file plugins/notifications/src/index.ts
 * @stamp 2026-07-27
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * The contract orchestrator/pluginLoader.ts expects (same as web/weather): an `info` object and an
 * async `registerTools`. No startBackgroundJobs — send_push_notification is purely a per-call
 * tool, nothing to poll (there is no autonomous sensor loop yet; see docs/spec.md's deferred
 * agent_routine dispatch).
 *
 * ntfy_topic is a secret (principles.md §12 — the ntfy server has no Cloudflare Access gate, so
 * the topic name alone grants publish/subscribe access) resolved via deps.credentials
 * (db/migrations/0034_notifications_credentials_settings.sql), same encrypted store the LLM/
 * Notion/calendar/web keys use — this is the only thing that gates registration, same one-secret
 * gate shape as web_search's brave_api_key. ntfy_server_url is deliberately NOT checked here: it's
 * plain orchestrator_settings config, read live by sendPushNotificationTool.ts on every call (same
 * shape as notifications_enabled) rather than baked in at boot, so both Settings-tab fields take
 * effect immediately with no restart. That also means the tool can be registered as soon as a
 * topic exists, even before the server url is filled in — the tool's own live check turns that gap
 * into a clean "not sent, ntfy_server_url is not configured" outcome rather than a crash.
 *
 * Deployment state: this workspace retired its self-hosted ntfy server on 2026-11-23, so
 * ntfy_topic and ntfy_server_url are both unset and registerTools returns no tools. The package
 * and its provider stay in the tree — pointing the two settings at any ntfy instance revives it
 * without a code change.
 *
 * @api-declaration
 * info — plugin identity
 * registerTools(deps) — returns [send_push_notification], or [] if ntfy_topic isn't configured
 *
 * @contract
 *   assertions:
 *     purity:          impure (resolves a credential; constructs a tool that does network + Postgres IO)
 *     state_ownership: []
 *     external_io:     [Postgres, via deps.credentials]
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { log } from '@dibbler/orchestrator/logger';
import { createNtfyProvider } from '@dibbler/orchestrator/ntfy-provider';
import { createSendPushNotificationTool } from './sendPushNotificationTool.js';

export const info = {
  id: 'notifications',
  name: 'Notifications',
  description: 'Outbound lockscreen push notifications (Ntfy) for time-sensitive alerts.',
  config: [
    {
      key: 'ntfy_server_url',
      kind: 'text',
      scope: 'household',
      label: 'ntfy server',
      help: 'Defaults to ntfy.sh. Point it at your own instance to keep notifications off the public one.',
    },
    {
      key: 'notifications_enabled',
      kind: 'toggle',
      scope: 'household',
      label: 'Send notifications',
      help: 'The deployment kill switch. Off means every push is skipped, including alarms.',
      default: false,
    },
    {
      key: 'ntfy_topic',
      kind: 'secret',
      scope: 'household',
      required: true,
      label: 'ntfy topic',
      help: 'A long random string; the phone subscribes to it. Shared with Temporal and School, which push alarms and digests through the same topic.',
    },
  ],
  version: '1.0.0',
  // Opted into the Settings checkbox: an install may not want this at all, or may want the
  // capability without its outside account (docs/modularity.md §1). Default-off.
  checkbox: true,
  surfaces: { tools: true },
  // The PluginInfo contract this package was written against. The loader refuses a package
  // whose declared apiVersion the host does not implement, with a message naming the field.
  apiVersion: '1',
};

export async function registerTools(deps: PluginDeps): Promise<RegisteredTool[]> {
  const topic = await deps.secrets.resolve('ntfy_topic', process.env.DIBBLER_NTFY_TOPIC);
  if (!topic) {
    log.info('notifications: no ntfy_topic configured (Settings tab or DIBBLER_NTFY_TOPIC), send_push_notification disabled');
    return [];
  }

  const provider = createNtfyProvider(topic);
  return [createSendPushNotificationTool(provider, deps.settings)];
}

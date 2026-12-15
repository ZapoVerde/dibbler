/**
 * @file plugins/whatsapp/src/index.ts
 * @stamp 2026-10-28
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * The contract orchestrator/pluginLoader.ts expects: `info` plus an async `registerTools`. No
 * startBackgroundJobs — ingestion is pushed by the bridge over the existing OpenAPI tool surface,
 * not polled, so the plugin owns no timers and no connection state. That is the whole point of the
 * sidecar shape: WhatsApp session handling, QR pairing, reconnects and presence belong to
 * bridge/whatsapp/, and this plugin only ever sees a normalised batch of rows.
 *
 * Registration is unconditional: the archive is local Postgres, so there is no credential to
 * resolve and no external service to be down. An empty archive simply returns no results.
 *
 * @api-declaration
 * info — plugin identity
 * registerTools() — returns [ingest_whatsapp_messages, search_whatsapp, get_whatsapp_thread]
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs tools that do Postgres IO; registration itself does none)
 *     state_ownership: []
 *     external_io:     []
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { createIngestMessagesTool } from './ingestMessagesTool.js';
import { createSearchMessagesTool } from './searchMessagesTool.js';
import { createGetThreadTool } from './getThreadTool.js';

export const info = {
  id: 'whatsapp',
  name: 'WhatsApp Archive',
  description: 'Read-only searchable archive of a linked WhatsApp account, fed by bridge/whatsapp/.',
  capabilitySummary:
    "Search this member's archived WhatsApp messages, captions and link previews for past " +
    'conversations, addresses, amounts and receipts. Read-only; never sends messages.',
  version: '1.0.0',
  // Opted into the Settings checkbox: an install may not want this at all, or may want the
  // capability without its outside account (docs/modularity.md §1). Default-off.
  checkbox: true,
  surfaces: { tools: true },
  // The PluginInfo contract this package was written against. The loader refuses a package
  // whose declared apiVersion the host does not implement, with a message naming the field.
  apiVersion: '1',
};

export async function registerTools(): Promise<RegisteredTool[]> {
  return [createIngestMessagesTool(), createSearchMessagesTool(), createGetThreadTool()];
}

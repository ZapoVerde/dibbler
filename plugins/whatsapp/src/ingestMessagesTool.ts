/**
 * @file plugins/whatsapp/src/ingestMessagesTool.ts
 * @stamp 2026-10-28
 * @architectural-role IO Wrapper — the ingest_whatsapp_messages RegisteredTool
 * @description
 * The bridge's write path, reached from the orchestrator's `/v1/internal/whatsapp/ingest` route
 * rather than by the model — the bridge already knows what it is sending, so there is no reasoning
 * for the platform to do, only authenticate, scope and store (principles.md §4). That route
 * runs this tool through `invokeTool`, so validation and RLS scoping are identical to any other
 * write. It is registered alongside the read tools because every tool lives in the one registry,
 * but `hidden: true` keeps it out of the model's manifest, tool discovery, the chat picker and the
 * OpenAPI spec: a conversation must never be able to fabricate messages into its own archive.
 *
 * Payload shape is validated by archiveTypes.ts before any SQL runs. On success the tool returns
 * only counts, never message content — the bridge does not need an echo, and an echo would put
 * other people's words back on the wire for no reason.
 *
 * @api-declaration
 * createIngestMessagesTool() — returns the ingest_whatsapp_messages RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via ctx.db)
 *     state_ownership: []
 *     external_io:     [Postgres (via ctx.db)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { parseIngestArgs } from './archiveTypes.js';
import { ingestMessages } from './archiveStore.js';

export function createIngestMessagesTool(): RegisteredTool {
  return {
    definition: {
      name: 'ingest_whatsapp_messages',
      description:
        'Machine-only: store a batch of WhatsApp messages forwarded by the linked-device bridge. ' +
        'Not for conversation — never call this to record something a user said in chat. ' +
        'Idempotent on WhatsApp message id, so a retried batch is safe.',
      parameters: {
        type: 'object',
        properties: {
          messages: {
            type: 'array',
            maxItems: 200,
            description: 'Normalised messages from the bridge, oldest first.',
            items: {
              type: 'object',
              properties: {
                wa_message_id: { type: 'string', description: 'WhatsApp message id (stable across retries).' },
                chat: {
                  type: 'object',
                  properties: {
                    wa_chat_id: { type: 'string', description: 'WhatsApp JID of the chat.' },
                    kind: { type: 'string', enum: ['dm', 'group', 'self', 'other'] },
                    title: { type: 'string', description: 'Contact or group name, when known.' },
                    participant_count: { type: 'integer', minimum: 0 },
                  },
                  required: ['wa_chat_id'],
                  additionalProperties: false,
                },
                sender_jid: { type: 'string' },
                sender_name: { type: 'string' },
                from_me: { type: 'boolean' },
                sent_at: { type: 'string', description: 'ISO-8601 timestamp.' },
                kind: {
                  type: 'string',
                  enum: ['text', 'image', 'video', 'document', 'voice', 'sticker', 'system', 'other'],
                },
                body: { type: 'string', description: 'Text body. Omit for media-only messages.' },
                caption: { type: 'string' },
                quoted_wa_message_id: { type: 'string' },
                media: {
                  type: 'object',
                  description: 'Metadata only — no bytes are stored.',
                  properties: {
                    mime: { type: 'string' },
                    file_name: { type: 'string' },
                    size_bytes: { type: 'integer', minimum: 0 },
                    duration_seconds: { type: 'number', minimum: 0 },
                    state: { type: 'string', enum: ['skipped', 'available', 'expired'] },
                  },
                  additionalProperties: false,
                },
                link: {
                  type: 'object',
                  description: 'Link preview metadata WhatsApp already sent with the message.',
                  properties: {
                    url: { type: 'string' },
                    title: { type: 'string' },
                    description: { type: 'string' },
                  },
                  required: ['url'],
                  additionalProperties: false,
                },
                is_bot: { type: 'boolean', description: 'True for the bridge\'s own self-chat notifications.' },
                deleted: { type: 'boolean', description: 'A revoke/tombstone: clears body and stamps deleted_at.' },
              },
              required: ['wa_message_id', 'chat', 'sent_at'],
              additionalProperties: false,
            },
          },
        },
        required: ['messages'],
        additionalProperties: false,
      },
    },
    // Hidden from the model's manifest, tool discovery and the OpenAPI spec, but still resolvable
    // by name through POST /v1/tools/:name — the IRC Downloads retry precedent. This is the one
    // tool in the plugin a conversation must never choose: ingest is the bridge's write path, and
    // a model that could see it might fabricate messages into its own member's archive.
    hidden: true,
    handler: async (args, ctx) => {
      const parsed = parseIngestArgs(args);
      return ingestMessages(ctx.db, ctx.userId, parsed.messages);
    },
  };
}

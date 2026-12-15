/**
 * @file orchestrator/src/tools/getRecentMessagesTool.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — the get_recent_messages core tool
 * @description
 * The model-facing read of the current chat's stored transcript. The turn already carries recent
 * history in its prompt; this exists for the cases where the model needs the exact persisted rows
 * (ids, timestamps, the full text after a summary) or a package needs a stable shape to work from.
 * The tool description tells it not to call this for everyday replies, because a read that
 * duplicates the prompt is pure token cost.
 *
 * It is deliberately bound to `ctx.chatId`, never to an argument: a model-supplied chat id would
 * let a turn reach sideways into another conversation. RLS still scopes the query, but the right
 * shape is "this chat or none".
 *
 * Each message is capped at 4,000 characters and reports `truncated`, so one enormous turn cannot
 * flood the context. The limit is clamped to 1..50 by the shared helper.
 *
 * @api-declaration
 *   createGetRecentMessagesTool() — returns the get_recent_messages RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads chat_messages through the caller's scoped DbSession)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { RegisteredTool } from '../orchestrator/toolRegistry.js';
import { readRecentChatMessages, RECENT_MESSAGES_MAX } from '../io/chatSessions/recentMessages.js';

const MAX_CONTENT_CHARS = 4_000;

export function createGetRecentMessagesTool(): RegisteredTool {
  return {
    definition: {
      name: 'get_recent_messages',
      description:
        'Read the most recent stored messages of the current chat. Use this only when the user asks about this conversation or you need the exact saved transcript — the current turn already carries the recent history, so do not call it for everyday replies.',
      parameters: {
        type: 'object',
        properties: {
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: RECENT_MESSAGES_MAX,
            description: 'How many messages to return, oldest first. Defaults to 12.',
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!ctx.chatId) {
        throw new Error('get_recent_messages is only available inside a chat');
      }

      const body = typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
      const limit = body.limit;
      if (
        limit !== undefined &&
        (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > RECENT_MESSAGES_MAX)
      ) {
        throw new Error(`get_recent_messages limit must be an integer between 1 and ${RECENT_MESSAGES_MAX}`);
      }

      const messages = await readRecentChatMessages(ctx.db, ctx.chatId, limit as number | undefined);
      return {
        chatId: ctx.chatId,
        count: messages.length,
        messages: messages.map((message) => ({
          messageId: message.messageId,
          role: message.role,
          content: message.content.slice(0, MAX_CONTENT_CHARS),
          truncated: message.content.length > MAX_CONTENT_CHARS,
          createdAt: message.createdAt,
        })),
      };
    },
  };
}

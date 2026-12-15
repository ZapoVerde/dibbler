/**
 * @file plugins/whatsapp/src/getThreadTool.ts
 * @stamp 2026-10-28
 * @architectural-role IO Wrapper — the get_whatsapp_thread RegisteredTool
 * @description
 * Search returns a hit; a hit out of context is often worse than no answer ("agreed, do it" says
 * nothing without the two messages before it). This tool pages a single chat backwards by time so
 * the model can read the exchange around a match without pulling the whole thread into a turn.
 *
 * `before` is the paging cursor: pass the oldest `sentAt` from the previous page. Deleted messages
 * stay in the result with `deleted: true` so the timeline keeps its shape and the model can tell
 * "there was a message here that was withdrawn" from "nothing was said".
 *
 * @api-declaration
 * createGetThreadTool() — returns the get_whatsapp_thread RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via ctx.db)
 *     state_ownership: []
 *     external_io:     [Postgres (via ctx.db)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { parseThreadArgs } from './archiveTypes.js';
import { getThread } from './archiveSearch.js';

export function createGetThreadTool(): RegisteredTool {
  return {
    definition: {
      name: 'get_whatsapp_thread',
      description:
        'Read a WhatsApp chat\'s recent messages in order, or the page immediately before a known ' +
        'timestamp. Use after search_whatsapp when a snippet needs its surrounding exchange. ' +
        'Returns chat metadata plus messages oldest-first.',
      parameters: {
        type: 'object',
        properties: {
          chat_id: { type: 'string', description: 'Chat uuid from a search result.' },
          before: { type: 'string', description: 'ISO-8601 cursor: return messages older than this.' },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Defaults to 30.' },
        },
        required: ['chat_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const parsed = parseThreadArgs(args);
      const thread = await getThread(ctx.db, ctx.userId, parsed);
      if (!thread) {
        return { found: false, reason: 'no chat with that id for this user' };
      }
      return { found: true, ...thread };
    },
  };
}

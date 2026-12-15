/**
 * @file plugins/whatsapp/src/searchMessagesTool.ts
 * @stamp 2026-10-28
 * @architectural-role IO Wrapper — the search_whatsapp RegisteredTool
 * @description
 * The retrieval half of the archive. The LLM decides when a question is really "what did someone
 * say in WhatsApp" versus a notes/documents search; this tool only validates and runs the query
 * (principles.md §2). Results carry the chat and sender so the model can cite who said what,
 * and a highlighted snippet so the answer can quote rather than paraphrase.
 *
 * Deliberately explicit rather than ambient: nothing here is injected into a chat's context
 * automatically. A conversation only sees WhatsApp content because the model chose to call this
 * tool, which keeps other people's messages out of unrelated household chat (principles.md §4).
 *
 * An empty query is a recent-messages browse, not an error — useful for "what's been happening"
 * without inventing a search term.
 *
 * @api-declaration
 * createSearchMessagesTool() — returns the search_whatsapp RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via ctx.db)
 *     state_ownership: []
 *     external_io:     [Postgres (via ctx.db)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { parseSearchArgs } from './archiveTypes.js';
import { searchMessages } from './archiveSearch.js';

export function createSearchMessagesTool(): RegisteredTool {
  return {
    definition: {
      name: 'search_whatsapp',
      description:
        'Search the archived WhatsApp messages (text, captions and extracted media text). Use for ' +
        'questions about what someone said, addresses, amounts, receipts, dates, or decisions that ' +
        'happened in WhatsApp. Web-style query syntax: quoted phrases, OR, and -exclusion. Omit ' +
        'query to browse the most recent messages. Never present a result as authored by the user ' +
        'without naming the chat and sender.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search terms. Empty string browses recent messages.' },
          chat_id: { type: 'string', description: 'Restrict to one chat (uuid returned by a previous search).' },
          since: { type: 'string', description: 'ISO-8601 lower bound on sent time, inclusive.' },
          until: { type: 'string', description: 'ISO-8601 upper bound on sent time, exclusive.' },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Defaults to 20.' },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const parsed = parseSearchArgs(args);
      return searchMessages(ctx.db, ctx.userId, parsed);
    },
  };
}

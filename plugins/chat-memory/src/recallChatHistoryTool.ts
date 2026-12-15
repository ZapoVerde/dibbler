/**
 * @file plugins/chat-memory/src/recallChatHistoryTool.ts
 * @stamp 2026-07-28
 * @architectural-role IO Wrapper — semantic search over one chat's archived turns
 * @description
 * The chat-lane RAG tool (docs/chat-memory.md) — same shape as
 * plugins/documents/src/searchDocumentsTool.ts, chat_chunks in place of document_chunks. Scoped to
 * the calling chat only (ctx.db's RLS still applies user_id, but chat_id further narrows to "this
 * conversation" — deliberately not a cross-chat search, since Canonize's own chat lane is per-chat
 * too and there's no product need yet to search a different chat's history from this one).
 *
 * Deliberately a tool the LLM chooses to call, not something silently injected into every prompt
 * (principles.md §2: the LLM reasons, nothing else does) — unlike chat_memory_entries (the
 * "key ideas" digest), which is small and unconditionally part of the chat's own system prompt
 * (server/httpServer.ts), full-turn recall is a deliberate reach into the archive and stays an
 * explicit, on-demand action.
 *
 * @api-declaration
 * createRecallChatHistoryTool(embeddings) — returns the recall_chat_history RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (embeddings provider call, Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [embeddings provider, Postgres (via the DbSession it's given)]
 */

import type { EmbeddingRuntime } from '@dibbler/orchestrator/embeddings';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { toPgVectorLiteral } from '@dibbler/orchestrator/pgvector';

interface ChunkRow {
  ordinal: number;
  summary: string;
  content: string;
}

function isRecallArgs(value: unknown): value is { chat_id: string; query: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>).chat_id === 'string' &&
    typeof (value as Record<string, unknown>).query === 'string'
  );
}

export function createRecallChatHistoryTool(embeddings: EmbeddingRuntime): RegisteredTool {
  return {
    definition: {
      name: 'recall_chat_history',
      description:
        "Semantic search over this chat's archived (no longer visible) turns: finds the passages whose meaning best " +
        'matches the query. Use this when something from earlier in a long conversation is relevant but no longer in ' +
        'view.',
      parameters: {
        type: 'object',
        properties: {
          chat_id: { type: 'string', description: 'The current chat_id.' },
          query: { type: 'string', description: 'What to search for.' },
        },
        required: ['chat_id', 'query'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isRecallArgs(args)) {
        throw new Error('recall_chat_history requires chat_id: string and query: string arguments');
      }
      // Active space only — see searchDocumentsTool.ts. The vector and the space id come from the
      // same embedQuery call, so a provider switch cannot rank one space's vectors with another's.
      const { spaceId, vector } = await embeddings.embedQuery(args.query);
      const rows = await ctx.db.query<ChunkRow>(
        `select c.ordinal, c.summary, c.content
         from chat_chunks c
         join embeddings e
           on e.subject_kind = 'chat_chunk'
          and e.subject_id = c.chunk_id
          and e.space_id = $4
         where c.user_id = $1 and c.chat_id = $2
         order by e.vector <-> $3
         limit 8`,
        [ctx.userId, args.chat_id, toPgVectorLiteral(vector), spaceId],
      );
      return rows.map((r) => ({ ordinal: r.ordinal, summary: r.summary, excerpt: r.content }));
    },
  };
}

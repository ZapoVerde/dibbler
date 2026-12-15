/**
 * @file plugins/documents/src/searchDocumentsTool.ts
 * @stamp 2026-07-25
 * @architectural-role IO Wrapper — semantic search over document chunks
 * @description
 * Ranks document_chunks by distance to the embedded query via pgvector's `<->`, joining `embeddings`
 * on (document_chunk, chunk_id) and filtering `e.space_id` to the active space. That predicate is
 * load-bearing, not cosmetic: a query vector from one space ranked against another errors on a
 * dimension mismatch, and same-width spaces would rank nonsense. The vector and the space id come
 * from one `embedQuery` call so they cannot drift apart. No ivfflat/hnsw index yet (household-scale
 * row counts don't need one; add one later without touching this file if that changes). Distinct
 * from list_documents' lexical search: this finds chunks by meaning, not matching text.
 *
 * tags optionally narrows the candidate set (document_chunks.tags overlap, &&) before ranking —
 * same auto-assigned tags list_documents/list_document_tags use.
 *
 * @api-declaration
 * createSearchDocumentsTool(embeddings) — returns the search_documents RegisteredTool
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
  doc_id: string;
  title: string | null;
  heading_path: string | null;
  content: string;
  tags: string[];
}

function isSearchDocumentsArgs(value: unknown): value is { query: string; tags?: string[] } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>).query === 'string'
  );
}

export function createSearchDocumentsTool(embeddings: EmbeddingRuntime): RegisteredTool {
  return {
    definition: {
      name: 'search_documents',
      description:
        "Semantic search over the user's saved documents: finds the passages whose meaning best matches the query, not just matching text. Returns ranked excerpts — follow up with get_document for a full document.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What to search for.' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Optional: only consider chunks having at least one of these tags.' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isSearchDocumentsArgs(args)) {
        throw new Error('search_documents requires a query: string argument');
      }
      const tags = args.tags?.length ? args.tags : null;
      // The space predicate is not decoration: pgvector rejects a distance between vectors of
      // different dimensions, and two spaces of the same width still rank nonsense against each
      // other. Search answers from the active space only, and the query vector comes from that same
      // space — so they cannot drift apart.
      const { spaceId, vector } = await embeddings.embedQuery(args.query);
      const rows = await ctx.db.query<ChunkRow>(
        `select dc.doc_id, d.title, dc.heading_path, dc.content, dc.tags
         from document_chunks dc
         join documents d on d.doc_id = dc.doc_id
         join embeddings e
           on e.subject_kind = 'document_chunk'
          and e.subject_id = dc.chunk_id
          and e.space_id = $4
         where dc.user_id = $1
           and ($3::text[] is null or dc.tags && $3)
         order by e.vector <-> $2
         limit 8`,
        [ctx.userId, toPgVectorLiteral(vector), tags, spaceId],
      );
      return rows.map((r) => ({
        docId: r.doc_id,
        title: r.title,
        headingPath: r.heading_path,
        excerpt: r.content,
        tags: r.tags,
      }));
    },
  };
}

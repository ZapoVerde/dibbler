/**
 * @file plugins/document-ingestion/src/ingestNoteTool.ts
 * @stamp 2026-07-23
 * @architectural-role IO Wrapper — the Document Ingestion plugin's orchestrator-facing tool
 * @description
 * docs/spec.md §6.1, wired as an orchestrator tool per principles.md §8: classifies the note
 * (classifyNote.ts), embeds the raw text, and writes both to unstructured_notes in one call. The
 * note row keeps no vector column after db/migrations/0127; its vector lives in `embeddings` as
 * subject_kind='note', tagged with the space that produced it.
 * pinned_tags is never written here — only auto_tags, category, summary_short — promotion to
 * pinned_tags is an explicit user action elsewhere (principles.md §3), never something this
 * pipeline decides on its own.
 *
 * raw_text and summary_short are encrypted (io/fieldCipher.ts) before the insert — classification
 * and embedding both run on plaintext first, since that's the whole point of the cipher living at
 * the IO boundary rather than upstream of it. category and auto_tags stay plaintext: they're
 * lower-sensitivity structured metadata, and encrypting them would block filtering by them later.
 *
 * llm, embeddings, and cipher are closed over at construction time rather than threaded through
 * ToolHandlerContext, so the shared context type doesn't grow per-plugin-need — each plugin
 * gets exactly the IO wrappers it uses, wired once by whatever composes the tool registry.
 *
 * @api-declaration
 * createIngestNoteTool(llm, embeddings, secrets) — returns the ingest_note RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (LLM, embeddings, and Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [LLM, embeddings provider, Postgres (via the DbSession it's given)]
 */

import type { EmbeddingRuntime } from '@dibbler/orchestrator/embeddings';
import type { PluginSecrets } from '@dibbler/orchestrator/plugin-secrets';
import type { LlmProvider } from '@dibbler/orchestrator/llm-types';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { classifyNote } from './classifyNote.js';

function isIngestArgs(value: unknown): value is { raw_text: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>).raw_text === 'string' &&
    (value as Record<string, unknown>).raw_text !== ''
  );
}

export function createIngestNoteTool(
  llm: LlmProvider,
  embeddings: EmbeddingRuntime,
  secrets: PluginSecrets,
): RegisteredTool {
  return {
    definition: {
      name: 'ingest_note',
      description:
        'Ingest a raw note: classify it, extract tags and a short summary, embed it, and store it.',
      parameters: {
        type: 'object',
        properties: {
          raw_text: { type: 'string', description: 'The raw note text to ingest.' },
        },
        required: ['raw_text'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isIngestArgs(args)) {
        throw new Error('ingest_note requires a non-empty raw_text: string argument');
      }
      const rawText = args.raw_text;

      const classification = await classifyNote(llm, rawText);
      // Notes are slated for deletion and their existing vectors are deliberately not migrated
      // (0127). New ones still belong to the active space, so `embeddings` stays the one home for a
      // vector, and a search that joins through it can never see an unnamed one.
      const batches = await embeddings.embedDocuments([rawText]);

      const rows = await ctx.db.query<{ note_id: string }>(
        `insert into unstructured_notes (user_id, raw_text, auto_tags, category, summary_short)
         values ($1, $2, $3, $4, $5)
         returning note_id`,
        [
          ctx.userId,
          secrets.seal(rawText),
          classification.auto_tags,
          classification.category,
          secrets.seal(classification.summary_short),
        ],
      );
      const noteId = rows[0]?.note_id;
      if (noteId && batches.length > 0) {
        await embeddings.writeVectors(ctx.db, ctx.userId, 'note', noteId, batches);
      }

      return {
        noteId,
        category: classification.category,
        autoTags: classification.auto_tags,
        summaryShort: classification.summary_short,
      };
    },
  };
}

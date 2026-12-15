/**
 * @file plugins/documents/src/saveDocument.ts
 * @stamp 2026-11-13
 * @architectural-role Orchestrator — sequences a document save across git, the LLM, and Postgres
 * @description
 * Shared by save_document and ingest_url's tool handlers, so both go through exactly one save
 * sequence rather than two copies of it: commit the markdown to the user's own content repo
 * (gitRepo.ts), summarize+embed it (classifyDocument.ts / the injected EmbeddingRuntime), then
 * upsert the `documents` row keyed on (repo, file_path) so re-saving the same document updates its
 * existing row instead of creating a duplicate. `repo` is a per-user label (`local/<user_id>`), not
 * a real remote — see gitRepo.ts's module preamble for why every user gets their own local repo.
 *
 * Vectors are optional annotations, not the artefact. A deployment with no active embedding space
 * still saves — the file commits and the rows land without `embeddings` rows, and only semantic
 * search is unavailable (docs/modularity.md §1). A transient embeddings failure still throws, so an
 * outage is retried rather than silently leaving every chunk unsearchable. Each vector is written to
 * every space the runtime names — the active one plus any open transfer target — which is what keeps
 * a backfill's flip from missing rows saved while it ran.
 *
 * Also splits the document into chunks (chunkDocument.ts) and replaces its `document_chunks` rows
 * — delete-then-reinsert rather than upsert, since chunk count/boundaries can shift between saves
 * of the same document, same as how re-clipping a URL already replaces the whole document. The
 * doc-level embedding/summary above are unchanged and kept alongside these (list_documents' browse
 * still wants a document-level summary); the chunk embeddings are what search_documents actually
 * queries.
 *
 * Each chunk also gets auto-tagged (classifyDocument.ts's tagChunks), fed the user's existing tag
 * vocabulary (queried fresh on every save) as a nudge toward reuse rather than inventing near-
 * duplicates — see tagChunks's module preamble for why this is a nudge, not a guarantee.
 *
 * `args.metadata` (ingest_url only — save_document's manual path never sets it) drives two
 * separate things: a YAML frontmatter block prepended only to the string written to git (so a
 * clip is self-describing to a person or tool browsing the raw repo directly), and the new
 * `documents.source_url/site_name/author/published_at` columns (structured, queryable). Crucially
 * the frontmatter is NOT prepended to `args.contentMarkdown` itself — that string is what
 * chunkDocument/the doc-level embedding actually see, so frontmatter never pollutes chunk
 * boundaries, chunk embeddings, or tags.
 *
 * @api-declaration
 * saveDocument(deps, userId, args) — returns the upserted document's id/title/summary/commit sha
 *
 * @contract
 *   assertions:
 *     purity:          impure (filesystem/git via gitRepo.ts, LLM, embeddings, Postgres)
 *     state_ownership: []
 *     external_io:     [filesystem, the local `git` binary, LLM, embeddings provider, Postgres]
 */

import { stringify as toYaml } from 'yaml';
import { embedBatchesOrNull, type EmbeddingRuntime } from '@dibbler/orchestrator/embeddings';
import { log } from '@dibbler/orchestrator/logger';
import type { LlmProvider } from '@dibbler/orchestrator/llm-types';
import type { DbSession } from '@dibbler/orchestrator/postgres';
import { chunkDocument } from './chunkDocument.js';
import { summarizeDocument, tagChunks } from './classifyDocument.js';
import { slugifyTitle, writeDocumentFile } from './gitRepo.js';

export interface SaveDocumentMetadata {
  sourceUrl: string;
  siteName: string | null;
  author: string | null;
  publishedAt: string | null;
}

export interface SaveDocumentArgs {
  title: string;
  contentMarkdown: string;
  path?: string;
  metadata?: SaveDocumentMetadata;
}

function buildFrontmatter(title: string, metadata: SaveDocumentMetadata): string {
  const frontmatter = toYaml({
    title,
    source: metadata.sourceUrl,
    domain: new URL(metadata.sourceUrl).hostname,
    author: metadata.author,
    date_saved: new Date().toISOString().slice(0, 10),
  });
  return `---\n${frontmatter}---\n\n`;
}

export interface SaveDocumentResult {
  docId: string;
  title: string;
  filePath: string;
  summaryShort: string;
  commitSha: string;
}

interface DocumentRow {
  doc_id: string;
  title: string;
  file_path: string;
  summary_short: string;
}

interface TagRow {
  tag: string;
}

export async function saveDocument(
  deps: { llm: LlmProvider; embeddings: EmbeddingRuntime; db: DbSession },
  userId: string,
  args: SaveDocumentArgs,
): Promise<SaveDocumentResult> {
  const filePath = args.path?.trim() || slugifyTitle(args.title);
  const repo = `local/${userId}`;
  const chunks = chunkDocument(args.title, args.contentMarkdown);
  const fileContent = args.metadata
    ? buildFrontmatter(args.title, args.metadata) + args.contentMarkdown
    : args.contentMarkdown;

  const [commitSha, existingTagRows] = await Promise.all([
    writeDocumentFile(userId, filePath, fileContent, `save: ${args.title}`),
    deps.db.query<TagRow>('select distinct unnest(tags) as tag from document_chunks where user_id = $1 order by tag', [
      userId,
    ]),
  ]);
  const existingTags = existingTagRows.map((r) => r.tag);

  // Vectors are an annotation, not the document. A deployment with no Voyage key is supported
  // (docs/modularity.md §1), so an absent configuration saves the file and row unannotated; every
  // other embeddings failure still throws rather than silently costing the vectors.
  const [summaryShort, documentEmbed, chunksEmbed, chunkTags] = await Promise.all([
    summarizeDocument(deps.llm, args.title, args.contentMarkdown),
    embedBatchesOrNull(deps.embeddings, [args.contentMarkdown]),
    embedBatchesOrNull(deps.embeddings, chunks.map((c) => c.content)),
    tagChunks(deps.llm, existingTags, chunks),
  ]);
  const embedReason = documentEmbed.reason ?? chunksEmbed.reason;
  if (embedReason) {
    log.warn('save_document: embeddings are not configured; saved without vectors', {
      userId,
      docPath: filePath,
      reason: embedReason.message,
    });
  }

  const [row] = await deps.db.query<DocumentRow>(
    `insert into documents (
       user_id, repo, file_path, last_synced_sha, summary_short, title, status,
       source_url, site_name, author, published_at
     )
     values ($1, $2, $3, $4, $5, $6, 'fresh', $7, $8, $9, $10)
     on conflict (repo, file_path) do update set
       last_synced_sha = excluded.last_synced_sha,
       summary_short = excluded.summary_short,
       title = excluded.title,
       status = 'fresh',
       updated_at = now(),
       source_url = excluded.source_url,
       site_name = excluded.site_name,
       author = excluded.author,
       published_at = excluded.published_at
     returning doc_id, title, file_path, summary_short`,
    [
      userId,
      repo,
      filePath,
      commitSha,
      summaryShort,
      args.title,
      args.metadata?.sourceUrl ?? null,
      args.metadata?.siteName ?? null,
      args.metadata?.author ?? null,
      args.metadata?.publishedAt ?? null,
    ],
  );
  const docId = row!.doc_id;

  // The old chunks' vectors would point at rows that are about to disappear; delete them with the
  // chunks rather than leaving orphans that only a join would filter out.
  await deps.db.query(
    `delete from embeddings
      where subject_kind = 'document_chunk'
        and subject_id in (select chunk_id from document_chunks where doc_id = $1)`,
    [docId],
  );
  await deps.db.query('delete from document_chunks where doc_id = $1', [docId]);
  for (const [i, chunk] of chunks.entries()) {
    const [inserted] = await deps.db.query<{ chunk_id: string }>(
      `insert into document_chunks (doc_id, user_id, ordinal, heading_path, content, tags)
       values ($1, $2, $3, $4, $5, $6)
       returning chunk_id`,
      [docId, userId, chunk.ordinal, chunk.headingPath, chunk.content, chunkTags.get(chunk.ordinal) ?? []],
    );
    if (chunksEmbed.batches) {
      await deps.embeddings.writeVectors(
        deps.db,
        userId,
        'document_chunk',
        inserted!.chunk_id,
        chunksEmbed.batches.map((batch) => ({
          spaceId: batch.spaceId,
          vectors: [batch.vectors[i]!],
        })),
      );
    }
  }
  if (documentEmbed.batches) {
    await deps.embeddings.writeVectors(deps.db, userId, 'document', docId, documentEmbed.batches);
  }

  return {
    docId,
    title: row!.title,
    filePath: row!.file_path,
    summaryShort: row!.summary_short,
    commitSha,
  };
}

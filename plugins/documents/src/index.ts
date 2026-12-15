/**
 * @file plugins/documents/src/index.ts
 * @stamp 2026-07-25
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * The contract orchestrator/pluginLoader.ts expects (same as notes/lists/recipes/document-
 * ingestion): an `info` object and an async `registerTools`. Needs deps.llm for
 * save_document/ingest_url's summarize+tag step (classifyDocument.ts), and deps.embeddings for the
 * vectors those tools add when a key is configured and for search_documents' query embedding;
 * everything else (gitRepo.ts's local repos, ctx.db) is either plugin-local or supplied per-call,
 * same as notes. A missing embeddings configuration disables the vectors, not the save.
 *
 * @api-declaration
 * info — plugin identity
 * registerTools(deps) — returns [save_document, get_document, list_documents, ingest_url,
 *   search_documents, list_document_tags]
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs tools that do IO)
 *     state_ownership: []
 *     external_io:     []
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { createGetDocumentTool } from './getDocumentTool.js';
import { createIngestUrlTool } from './ingestUrlTool.js';
import { createListDocumentsTool } from './listDocumentsTool.js';
import { createListDocumentTagsTool } from './listDocumentTagsTool.js';
import { createSaveDocumentTool } from './saveDocumentTool.js';
import { createSearchDocumentsTool } from './searchDocumentsTool.js';

export const info = {
  id: 'documents',
  name: 'Documents',
  description: 'Markdown documents backed by a local per-user git repository: save, read, list, search, and clip web pages.',
  version: '1.0.0',
  // The PluginInfo contract this package was written against. The loader refuses a package
  // whose declared apiVersion the host does not implement, with a message naming the field.
  apiVersion: '1',
};

export async function registerTools(deps: PluginDeps): Promise<RegisteredTool[]> {
  return [
    createSaveDocumentTool(deps.llm, deps.embeddings),
    createGetDocumentTool(),
    createListDocumentsTool(),
    createIngestUrlTool(deps.llm, deps.embeddings),
    createSearchDocumentsTool(deps.embeddings),
    createListDocumentTagsTool(),
  ];
}

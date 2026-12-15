/**
 * @file plugins/documents/src/htmlToMarkdown.ts
 * @stamp 2026-11-25
 * @architectural-role Pure Function — HTML page -> readable, "pretty" Markdown (compatibility façade)
 * @description
 * The web clipper conversion itself now lives in `@dibbler/orchestrator/readable-article`, because
 * `plugins/web`'s `read_url` needs the identical transformation and a second copy would drift on
 * the details that matter (Readability's threshold, absolute-URL resolution, the metadata fallback
 * order). This module keeps the name and the shape `ingestUrlTool.ts` already imports, so the
 * clipper's own call site did not have to change for a move that is not its business.
 *
 * It deliberately holds no logic: the types are aliases and the function is a re-export. Anything
 * added here would be a second implementation again — put a change in the orchestrator module.
 *
 * @api-declaration
 * ClippedDocument — alias of ReadableArticle
 * htmlToMarkdown(html, url) — re-exported from @dibbler/orchestrator/readable-article
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the module it names carries the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export { htmlToReadable as htmlToMarkdown } from '@dibbler/orchestrator/readable-article';
export type { ReadableArticle as ClippedDocument } from '@dibbler/orchestrator/readable-article';

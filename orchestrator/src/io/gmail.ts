/**
 * @file orchestrator/src/io/gmail.ts
 * @stamp 2026-12-11
 * @architectural-role Pure Function — compatibility façade re-exporting the Gmail client modules
 * @description
 * The public import boundary for the read-mostly Gmail connector (docs/spec.md §6.3). Four
 * modules import types from this path and two server/io modules build their client here, so this
 * file stays a façade rather than forcing callers to care where the implementation moved. It
 * contains no implementation and must not accumulate any again.
 *
 * The connector was one 349-line IO Wrapper, over the §10 budget. It is now split along its own
 * seams, one role per module under gmail/:
 *
 *   types.ts      Pure Function — GmailClientConfig, GmailMessageSummary, GmailAttachment,
 *                 GmailMessage, GmailClient
 *   model.ts      Pure Function — the raw payload shapes plus getHeader, decodeBase64Url,
 *                 collectParts, isHtmlStub, extractBody, toSummary
 *   transport.ts  IO Wrapper — requestToken, the per-instance access-token cache/refresh, the
 *                 authenticated apiFetch seam, and mapWithConcurrency
 *   client.ts     IO Wrapper — createGmailClient and its profile/search/get/attachment/modify/label
 *                 methods
 *
 * Behaviour is unchanged for the existing calls: same MIME tree walk, same base64url decoding,
 * same HTML-stub fallback, same 20,000-character truncation, same search caps, and the same token
 * refresh with its 60-second expiry skew. `getAttachment` is the one addition — one REST call and
 * a base64url decode at this boundary, so callers receive bytes rather than re-implementing it.
 * The separate OAuth grant and its failure isolation from Calendar are unchanged too; that
 * rationale moved with transport.ts.
 *
 * @api-declaration
 * createGmailClient(config) -> GmailClient | undefined — undefined unless client id/secret/refresh
 *   token are all given
 * GmailClientConfig, GmailMessageSummary, GmailAttachment, GmailMessage, GmailClient — the names
 * the connector exports, including the attachment id and `getAttachment` added for email reading.
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export type {
  GmailAttachment,
  GmailClient,
  GmailClientConfig,
  GmailMessage,
  GmailMessageSummary,
} from './gmail/types.js';
export { createGmailClient } from './gmail/client.js';

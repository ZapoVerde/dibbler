/**
 * @file orchestrator/src/io/gmail/types.ts
 * @stamp 2026-12-11
 * @architectural-role Pure Function — the Gmail client's public vocabulary
 * @description
 * Every type a caller of the Gmail connector names, moved verbatim out of io/gmail.ts when that
 * file outgrew the §10 budget. The façade at io/gmail.ts re-exports all of these, so importers
 * never learned where they moved.
 *
 * `GmailClient` is the whole surface the orchestrator uses: profile, the chat search and the
 * higher-capped sync search, one full message read, one attachment download, label modification,
 * and the label lookup / ensure pair. The method comments that explain *why* a caller would use
 * each one moved with the signatures, so this file stays the single description of the contract.
 *
 * No implementation lives here — it is declarations only.
 *
 * @api-declaration
 * GmailClientConfig, GmailMessageSummary, GmailAttachment, GmailMessage, GmailClient — the same
 * names and signatures the pre-split io/gmail.ts exported.
 *
 * @contract
 *   assertions:
 *     purity:          pure (declarations only; nothing performs IO)
 *     state_ownership: []
 *     external_io:     []
 */

export interface GmailClientConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export interface GmailMessageSummary {
  id: string;
  threadId: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  snippet: string;
  labels: string[];
}

export interface GmailAttachment {
  filename: string;
  mimeType: string;
  size: number;
  /** Gmail's opaque id for a separate `messages.attachments.get` request. Present on a real
   *  attachment; absent on an inline body part, whose bytes are already in the message payload. */
  attachmentId?: string;
}

export interface GmailMessage extends GmailMessageSummary {
  cc: string;
  body: string;
  attachments: GmailAttachment[];
}

export interface GmailClient {
  /** The authenticated mailbox's address. Recorded as the non-secret label when a member connects,
   *  so the Settings panel can say *which* account is linked without ever reading the token. */
  getProfile(): Promise<{ emailAddress: string }>;
  searchMessages(query: string, maxResults?: number): Promise<GmailMessageSummary[]>;
  /** Internal sync/reconcile search: same result shape as searchMessages but capped at 500
   *  instead of the chat tool's 20. */
  searchMessagesForSync(query: string, maxResults?: number): Promise<GmailMessageSummary[]>;
  getMessage(messageId: string): Promise<GmailMessage>;
  /** Download one attachment's raw bytes. The existing `gmail.modify` grant already covers
   *  `messages.attachments.get`, so this needs no new consent screen. Bytes rather than text:
   *  the caller knows the filename/mime type and decides how to decode them (PDF, docx, ...). */
  getAttachment(messageId: string, attachmentId: string): Promise<Buffer>;
  /** Add/remove Gmail labels on one message (requires the gmail.modify grant). Callers decide
   *  which category labels to swap; this method never sends or deletes mail. */
  modifyMessageLabels(messageId: string, addLabelIds: string[], removeLabelIds: string[]): Promise<void>;
  /** Find a user label id by exact display name, without creating anything. */
  findLabelId(name: string): Promise<string | undefined>;
  /** Find the label by name or create it (visible), cached for this client instance. */
  ensureLabel(name: string): Promise<string>;
}

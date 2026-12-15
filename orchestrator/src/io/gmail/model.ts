/**
 * @file orchestrator/src/io/gmail/model.ts
 * @stamp 2026-12-11
 * @architectural-role Pure Function — Gmail payload shapes and MIME/body extraction
 * @description
 * The pure half of the Gmail connector, moved verbatim out of io/gmail.ts when that file outgrew
 * the §10 budget. It turns Gmail's nested payload tree into a GmailMessageSummary or a truncated
 * text body, and nothing here performs IO: every function is data in, derived data out.
 *
 * The raw Gmail shapes (`GmailHeader`, `GmailPart`, `RawGmailMessage`) live here because this is
 * where they are understood. They are exported only so client.ts can type its `format=full` and
 * `format=metadata` casts; they are not part of the public facade.
 *
 * The HTML-stub rule and the 20,000-character truncation are unchanged from the pre-split file.
 * `isHtmlStub` exists because Seesaw and C2G send a one-line "view this in HTML" text/plain part
 * alongside the real HTML body; treating that stub as the body made a teacher's letter look
 * empty, while a short genuine reply must still be kept.
 *
 * @api-declaration
 * getHeader(headers, name) -> string — case-insensitive header lookup, '' when absent
 * decodeBase64Url(data) -> string — UTF-8 text from Gmail's base64url body data
 * collectParts(part, texts, htmls, attachments) -> void — walks the MIME tree
 * isHtmlStub(text) -> boolean — true for empty or "view this in HTML" placeholder prose
 * extractBody(payload) -> { body, attachments } — plain text preferred, HTML fallback, truncated
 * toSummary(raw) -> GmailMessageSummary — headers plus snippet and labels
 *
 * @contract
 *   assertions:
 *     purity:          pure (string and shape transforms only)
 *     state_ownership: []
 *     external_io:     []
 */

import { convertHtmlToMarkdown } from '../../util/htmlToMarkdown.js';
import type { GmailAttachment, GmailMessageSummary } from './types.js';

const MAX_BODY_CHARS = 20_000;

export interface GmailHeader {
  name?: string;
  value?: string;
}

export interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailPart[];
}

export interface RawGmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailPart;
}

export function getHeader(headers: GmailHeader[] | undefined, name: string): string {
  const match = (headers ?? []).find((h) => h.name?.toLowerCase() === name.toLowerCase());
  return match?.value ?? '';
}

export function decodeBase64Url(data: string): string {
  return Buffer.from(data, 'base64url').toString('utf8');
}

export function collectParts(part: GmailPart | undefined, texts: string[], htmls: string[], attachments: GmailAttachment[]): void {
  if (!part) return;

  if (part.filename && part.filename.length > 0) {
    attachments.push({
      filename: part.filename,
      mimeType: part.mimeType ?? 'application/octet-stream',
      size: part.body?.size ?? 0,
      ...(part.body?.attachmentId ? { attachmentId: part.body.attachmentId } : {}),
    });
  }

  if (part.body?.data) {
    if (part.mimeType === 'text/plain') texts.push(decodeBase64Url(part.body.data));
    else if (part.mimeType === 'text/html') htmls.push(decodeBase64Url(part.body.data));
  }

  for (const child of part.parts ?? []) collectParts(child, texts, htmls, attachments);
}

/** Plain-text parts that exist only to tell the reader to open the HTML version — Seesaw sends
 *  "This email is best viewed in HTML.", John XXIII's C2G sends "Please use an email client that
 *  supports HTML messages". These are stubs, not the message: treating them as the body made a
 *  teacher's letter look empty. Anything of real length is left alone so a short genuine reply
 *  ("kind regards, Alex") is never discarded. */
const HTML_STUB_MAX_CHARS = 200;
const HTML_STUB_RE =
  /best viewed in html|supports html|html version of this (email|message)|view (this email|it) in (a|your) (web )?browser|enable html|this (email|message) (is|requires) (best viewed|html)/i;

export function isHtmlStub(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.length > HTML_STUB_MAX_CHARS) return false;
  return HTML_STUB_RE.test(trimmed);
}

export function extractBody(payload: GmailPart | undefined): { body: string; attachments: GmailAttachment[] } {
  const texts: string[] = [];
  const htmls: string[] = [];
  const attachments: GmailAttachment[] = [];
  collectParts(payload, texts, htmls, attachments);

  let body = texts.join('\n\n').trim();
  // multipart/alternative carries both a plain and an HTML part. Prefer the plain one for fidelity,
  // but only when it actually holds the message: Seesaw and C2G send a one-line "view this in HTML"
  // stub as text/plain, and taking that as the body made a teacher's letter read as empty.
  if (htmls.length > 0 && isHtmlStub(body)) body = convertHtmlToMarkdown(htmls.join('\n')).trim();

  if (body.length > MAX_BODY_CHARS) {
    body = `${body.slice(0, MAX_BODY_CHARS)}\n\n[truncated at ${MAX_BODY_CHARS} characters]`;
  }

  return { body, attachments };
}

export function toSummary(raw: RawGmailMessage): GmailMessageSummary {
  const headers = raw.payload?.headers;
  const internalDate = raw.internalDate ? new Date(Number(raw.internalDate)).toISOString() : '';
  return {
    id: raw.id,
    threadId: raw.threadId,
    from: getHeader(headers, 'From'),
    to: getHeader(headers, 'To'),
    subject: getHeader(headers, 'Subject') || '(no subject)',
    date: getHeader(headers, 'Date') || internalDate,
    snippet: raw.snippet ?? '',
    labels: raw.labelIds ?? [],
  };
}

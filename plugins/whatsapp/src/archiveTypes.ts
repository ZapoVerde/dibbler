/**
 * @file plugins/whatsapp/src/archiveTypes.ts
 * @stamp 2026-10-28
 * @architectural-role Pure Function — argument shapes and validation for the WhatsApp archive
 * @description
 * The bridge (bridge/whatsapp/) is an untrusted external caller as far as this plugin is
 * concerned: it holds a bearer key but its payloads are still just strings off a socket. Every
 * value that reaches SQL is normalised and range-checked here, once, so the tools and the store
 * never have to re-litigate shape (principles.md §4 — whose data this is comes from ctx.userId,
 * never from anything in the payload; every field below is content, not identity).
 *
 * `sent_at` is accepted as an ISO-8601 string and converted to a Date at the boundary. WhatsApp
 * timestamps arrive as seconds-since-epoch in the raw protocol; the bridge converts to ISO before
 * sending, so this module only ever sees the normal form.
 *
 * A batch is capped at 200 messages. The bridge flushes on a short timer, so a larger batch means
 * something is wrong upstream, and a bounded batch keeps one tool call's transaction (and its
 * parameter count) predictable.
 *
 * @api-declaration
 * parseIngestArgs(value) — IngestArgs, throws on any malformed field
 * parseSearchArgs(value) — SearchArgs with defaults applied
 * parseThreadArgs(value) — ThreadArgs with defaults applied
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export const MESSAGE_KINDS = [
  'text',
  'image',
  'video',
  'document',
  'voice',
  'sticker',
  'system',
  'other',
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export const CHAT_KINDS = ['dm', 'group', 'self', 'other'] as const;
export type ChatKind = (typeof CHAT_KINDS)[number];

export const MEDIA_STATES = ['skipped', 'available', 'expired'] as const;
export type MediaState = (typeof MEDIA_STATES)[number];

export interface IngestChat {
  waChatId: string;
  kind: ChatKind;
  title: string | null;
  participantCount: number | null;
}

export interface IngestLink {
  url: string;
  title: string | null;
  description: string | null;
}

export interface IngestMessage {
  waMessageId: string;
  chat: IngestChat;
  senderJid: string | null;
  senderName: string | null;
  fromMe: boolean;
  sentAt: Date;
  kind: MessageKind;
  body: string | null;
  caption: string | null;
  quotedWaMessageId: string | null;
  mediaMime: string | null;
  mediaFileName: string | null;
  mediaSizeBytes: number | null;
  mediaDurationSeconds: number | null;
  mediaState: MediaState | null;
  isBot: boolean;
  deleted: boolean;
  link: IngestLink | null;
}

export interface IngestArgs {
  messages: IngestMessage[];
}

export interface SearchArgs {
  query: string;
  chatId: string | null;
  since: string | null;
  until: string | null;
  limit: number;
}

export interface ThreadArgs {
  chatId: string;
  before: string | null;
  limit: number;
}

const MAX_BATCH = 200;
const MAX_LIMIT = 50;

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected a JSON object');
  }
  return value as Record<string, unknown>;
}

function optionalString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error(`${field} must be a string or null`);
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function requiredString(value: unknown, field: string): string {
  const s = optionalString(value, field);
  if (!s) throw new Error(`${field} is required`);
  return s;
}

function optionalBoolean(value: unknown, field: string): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') throw new Error(`${field} must be a boolean`);
  return value;
}

function optionalNumber(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${field} must be a non-negative number or null`);
  }
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string, fallback: T): T {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new Error(`${field} must be one of: ${allowed.join(', ')}`);
  }
  return value as T;
}

function parseChat(value: unknown): IngestChat {
  const chat = asRecord(value);
  return {
    waChatId: requiredString(chat.wa_chat_id, 'chat.wa_chat_id'),
    kind: oneOf(chat.kind, CHAT_KINDS, 'chat.kind', 'dm'),
    title: optionalString(chat.title, 'chat.title'),
    participantCount: optionalNumber(chat.participant_count, 'chat.participant_count'),
  };
}

function parseLink(value: unknown): IngestLink | null {
  if (value === undefined || value === null) return null;
  const link = asRecord(value);
  return {
    url: requiredString(link.url, 'link.url'),
    title: optionalString(link.title, 'link.title'),
    description: optionalString(link.description, 'link.description'),
  };
}

function parseTimestamp(value: unknown, field: string): Date {
  const raw = requiredString(value, field);
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) throw new Error(`${field} is not a valid ISO-8601 timestamp`);
  return parsed;
}

function parseMessage(value: unknown): IngestMessage {
  const m = asRecord(value);
  const media = m.media === undefined || m.media === null ? null : asRecord(m.media);

  return {
    waMessageId: requiredString(m.wa_message_id, 'messages[].wa_message_id'),
    chat: parseChat(m.chat),
    senderJid: optionalString(m.sender_jid, 'messages[].sender_jid'),
    senderName: optionalString(m.sender_name, 'messages[].sender_name'),
    fromMe: optionalBoolean(m.from_me, 'messages[].from_me'),
    sentAt: parseTimestamp(m.sent_at, 'messages[].sent_at'),
    kind: oneOf(m.kind, MESSAGE_KINDS, 'messages[].kind', 'text'),
    body: optionalString(m.body, 'messages[].body'),
    caption: optionalString(m.caption, 'messages[].caption'),
    quotedWaMessageId: optionalString(m.quoted_wa_message_id, 'messages[].quoted_wa_message_id'),
    mediaMime: media ? optionalString(media.mime, 'messages[].media.mime') : null,
    mediaFileName: media ? optionalString(media.file_name, 'messages[].media.file_name') : null,
    mediaSizeBytes: media ? optionalNumber(media.size_bytes, 'messages[].media.size_bytes') : null,
    mediaDurationSeconds: media ? optionalNumber(media.duration_seconds, 'messages[].media.duration_seconds') : null,
    mediaState: media ? oneOf(media.state, MEDIA_STATES, 'messages[].media.state', 'skipped') : null,
    isBot: optionalBoolean(m.is_bot, 'messages[].is_bot'),
    deleted: optionalBoolean(m.deleted, 'messages[].deleted'),
    link: parseLink(m.link),
  };
}

export function parseIngestArgs(value: unknown): IngestArgs {
  const args = asRecord(value);
  if (!Array.isArray(args.messages) || args.messages.length === 0) {
    throw new Error('messages must be a non-empty array');
  }
  if (args.messages.length > MAX_BATCH) {
    throw new Error(`messages is limited to ${MAX_BATCH} entries per call`);
  }
  // A deleted message carries no body: the bridge sends the tombstone, and the store keeps the
  // original sender/time so a thread still reads in order.
  return { messages: args.messages.map(parseMessage) };
}

function optionalUuid(value: unknown, field: string): string | null {
  const s = optionalString(value, field);
  if (s === null) return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) {
    throw new Error(`${field} must be a uuid`);
  }
  return s;
}

function optionalTimestamp(value: unknown, field: string): string | null {
  const s = optionalString(value, field);
  if (s === null) return null;
  if (Number.isNaN(new Date(s).getTime())) throw new Error(`${field} is not a valid ISO-8601 timestamp`);
  return s;
}

export function parseSearchArgs(value: unknown): SearchArgs {
  const args = value === undefined || value === null ? {} : asRecord(value);
  const rawLimit = optionalNumber(args.limit, 'limit');
  return {
    query: optionalString(args.query, 'query') ?? '',
    chatId: optionalUuid(args.chat_id, 'chat_id'),
    since: optionalTimestamp(args.since, 'since'),
    until: optionalTimestamp(args.until, 'until'),
    limit: rawLimit === null ? 20 : Math.min(Math.max(1, Math.floor(rawLimit)), MAX_LIMIT),
  };
}

export function parseThreadArgs(value: unknown): ThreadArgs {
  const args = asRecord(value);
  const rawLimit = optionalNumber(args.limit, 'limit');
  const chatId = optionalUuid(args.chat_id, 'chat_id');
  if (!chatId) throw new Error('chat_id is required');
  return {
    chatId,
    before: optionalTimestamp(args.before, 'before'),
    limit: rawLimit === null ? 30 : Math.min(Math.max(1, Math.floor(rawLimit)), MAX_LIMIT),
  };
}

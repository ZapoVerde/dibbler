/**
 * @file bridge/whatsapp/src/normalize.js
 * @stamp 2026-10-28
 * @architectural-role Pure Functions — WAMessage -> ingest payload
 * @description
 * Converts one Baileys message into the exact object `ingest_whatsapp_messages` validates. This is
 * the only place that knows WhatsApp's shape; the plugin never sees a WAMessage, a protobuf, or a
 * Long. Kept pure so the mapping is testable without a socket, and so the bridge's "no reasoning"
 * rule stays true: it decides nothing about meaning, only about fields.
 *
 * No media is downloaded. Media messages carry metadata and a caption, with `media_state:
 * 'skipped'` — the phone remains the byte store (docs/whatsapp.md). A revoke becomes a tombstone
 * for the target id rather than a deletion, so the thread keeps its shape.
 *
 * Text fields that arrive as an empty string are normalised to null: the tool rejects
 * non-string/undefined ambiguity explicitly rather than guessing.
 *
 * @api-declaration
 * describeChat(message, ownJid) — { waChatId, kind }
 * normalizeMessage(message, { ownJid, chat, isBot }) — ingest payload, or null when there is
 *   nothing archivable
 */

import { jidNormalizedUser } from '@whiskeysockets/baileys';

const REVOKE = 0;

function asNumber(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return value;
  if (typeof value.toNumber === 'function') return value.toNumber();
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function textOrNull(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function unwrap(message) {
  let inner = message ?? {};
  for (const key of ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'documentWithCaptionMessage']) {
    if (inner?.[key]?.message) inner = inner[key].message;
  }
  return inner;
}

export function describeChat(message, ownJids) {
  const waChatId = message.key.remoteJid;
  const kind = ownJids.has(jidNormalizedUser(waChatId))
    ? 'self'
    : waChatId.endsWith('@g.us')
      ? 'group'
      : 'dm';
  return { waChatId, kind };
}

export function mediaContext(inner) {
  return (
    inner.extendedTextMessage?.contextInfo ??
    inner.imageMessage?.contextInfo ??
    inner.videoMessage?.contextInfo ??
    inner.documentMessage?.contextInfo ??
    inner.audioMessage?.contextInfo ??
    inner.stickerMessage?.contextInfo ??
    null
  );
}

/**
 * @returns {object | null}
 */
export function normalizeMessage(message, { chat, isBot = false }) {
  if (!message?.message || !message.key?.remoteJid) return null;

  const inner = unwrap(message.message);
  const sentAt = new Date(asNumber(message.messageTimestamp) * 1000);
  if (Number.isNaN(sentAt.getTime())) return null;
  const common = base(message, { chat, sentAt, isBot });

  const revoked = inner.protocolMessage?.type === REVOKE ? inner.protocolMessage.key?.id : null;
  if (revoked) {
    return {
      ...common,
      wa_message_id: revoked,
      kind: 'other',
      body: null,
      caption: null,
      deleted: true,
    };
  }

  const image = inner.imageMessage;
  const video = inner.videoMessage;
  const document = inner.documentMessage;
  const audio = inner.audioMessage;
  const sticker = inner.stickerMessage;
  const extended = inner.extendedTextMessage;
  const text = textOrNull(inner.conversation) ?? textOrNull(extended?.text);

  let kind = 'text';
  let media = null;
  let caption = null;

  if (image) {
    kind = 'image';
    caption = textOrNull(image.caption);
    media = { mime: image.mimetype ?? null, state: 'skipped', size_bytes: asNumber(image.fileLength) };
  } else if (video) {
    kind = 'video';
    caption = textOrNull(video.caption);
    media = { mime: video.mimetype ?? null, state: 'skipped', size_bytes: asNumber(video.fileLength) };
  } else if (document) {
    kind = 'document';
    caption = textOrNull(document.caption);
    media = {
      mime: document.mimetype ?? null,
      file_name: document.fileName ?? null,
      state: 'skipped',
      size_bytes: asNumber(document.fileLength),
    };
  } else if (audio) {
    kind = audio.ptt ? 'voice' : 'other';
    media = {
      mime: audio.mimetype ?? null,
      state: 'skipped',
      size_bytes: asNumber(audio.fileLength),
      duration_seconds: asNumber(audio.seconds),
    };
  } else if (sticker) {
    kind = 'sticker';
    media = { mime: sticker.mimetype ?? null, state: 'skipped', size_bytes: asNumber(sticker.fileLength) };
  } else if (inner.protocolMessage) {
    kind = 'system';
  } else if (!text) {
    kind = 'other';
  }

  // No text and no media metadata is a shape this bridge does not understand (a call log, a
  // reaction, a poll). Skipping is safer than inventing an empty row: reactions in particular
  // would otherwise bury real messages in a search.
  if (!text && !media && kind !== 'system') return null;

  const quoteId = mediaContext(inner)?.stanzaId ?? null;
  const link = extended?.canonicalUrl || extended?.matchedText
    ? {
        url: extended.canonicalUrl ?? extended.matchedText,
        title: textOrNull(extended.title),
        description: textOrNull(extended.description),
      }
    : null;

  return {
    ...common,
    kind,
    body: text,
    caption,
    quoted_wa_message_id: quoteId,
    media,
    link,
  };
}

function base(message, { chat, sentAt, isBot }) {
  const fromMe = Boolean(message.key.fromMe);
  const senderJid = chat.kind === 'group' ? message.key.participant : message.key.remoteJid;

  return {
    wa_message_id: message.key.id,
    chat: {
      wa_chat_id: chat.waChatId,
      kind: chat.kind,
      title: chat.title ?? null,
      participant_count: chat.participantCount ?? null,
    },
    sender_jid: senderJid ? jidNormalizedUser(senderJid) : null,
    sender_name: textOrNull(message.pushName),
    from_me: fromMe,
    sent_at: sentAt.toISOString(),
    is_bot: isBot,
    deleted: false,
  };
}

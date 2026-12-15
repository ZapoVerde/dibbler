/**
 * @file orchestrator/src/io/chatImages/store.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — chat-attached image rows and bytes
 * @description
 * The durable half of the chat image path: writing a new message's attachments beside it, reading
 * the summaries a chat still owns, and fetching one attachment's bytes. db/migrations/
 * 0082_chat_message_images.sql is the table, io/vision/imageStore.ts is the bytes on disk.
 *
 * insertMessageImages must run inside the same transaction as the message insert
 * (io/chatSessions.ts's appendMessages) so a partial turn can never leave an attachment pointing at
 * a message that was rolled back. Reads are user-scoped: an image id belonging to another household
 * member is simply invisible under the same RLS policy as everything else.
 *
 * Files are content-addressed and rewritten on every attach, so writing an already-present file is
 * a rename over identical content — cheap, and it refreshes mtime, which is exactly the "still in
 * use" signal the pruner reads. This module does not decide what to replay or when to prune.
 *
 * @api-declaration
 * insertMessageImages(session, store, ids, images) — rows + files for one message; caller supplies
 *   the message's transaction
 * loadChatImages(db, userId, chatId) — messageId -> summary list, no bytes
 * readChatImageBytes(db, userId, imageId, store) — one image's bytes, opening a user scope
 * readChatImageBytesInSession(session, imageId, store) — the same read in a scope the caller holds
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, filesystem)
 *     state_ownership: []
 *     external_io:     [Postgres, filesystem, io/vision/imageStore.ts]
 */

import { createHash } from 'node:crypto';
import type { DbSession, PostgresClient } from '../postgres.js';
import type { ImageStore } from '../vision/imageStore.js';
import { base64Length } from './model.js';
import type { ChatImageBytes, ChatImageIds, ChatImageMeta, NewMessageImage } from './types.js';

/** Writes the rows and the bytes for one message's attachments. Must run inside the same
 *  transaction as the message insert (io/chatSessions.ts's appendMessages) so a partial turn can
 *  never leave an attachment pointing at a message that was rolled back. */
export async function insertMessageImages(
  session: DbSession,
  store: ImageStore,
  ids: ChatImageIds & { messageId: string },
  images: readonly NewMessageImage[],
): Promise<void> {
  for (const [ordinal, image] of images.entries()) {
    const bytes = Buffer.from(image.base64, 'base64');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    // Writing an already-present file is a rename over identical content — cheap, and it refreshes
    // mtime, which is exactly the "still in use" signal the pruner reads.
    const filePath = await store.save(sha256, image.mimeType, image.base64);
    await session.query(
      `insert into chat_message_images
         (message_id, chat_id, user_id, ordinal, mime_type, sha256, file_path, byte_size)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [ids.messageId, ids.chatId, ids.userId, ordinal, image.mimeType, sha256, filePath, bytes.byteLength],
    );
  }
}

/** Every live attachment in a chat, grouped by message. Summary shape only — whether to pay for
 *  the bytes is the replay path's decision. */
export async function loadChatImages(
  db: PostgresClient,
  userId: string,
  chatId: string,
): Promise<Map<string, ChatImageMeta[]>> {
  const rows = await db.withUserScope(userId, (session) =>
    session.query<{ image_id: string; message_id: string; mime_type: string; byte_size: number; vision_image_id: string | null }>(
      `select image_id, message_id, mime_type, byte_size, vision_image_id
         from chat_message_images
        where chat_id = $1 and expires_at > now()
        order by message_id, ordinal`,
      [chatId],
    ),
  );
  const byMessage = new Map<string, ChatImageMeta[]>();
  for (const row of rows) {
    const list = byMessage.get(row.message_id) ?? [];
    list.push({
      imageId: row.image_id,
      mimeType: row.mime_type,
      base64Chars: base64Length(Number(row.byte_size)),
      visionImageId: row.vision_image_id,
    });
    byMessage.set(row.message_id, list);
  }
  return byMessage;
}

/** One attachment's bytes, user-scoped through the same RLS policy as everything else — an image id
 *  belonging to another workspace member is simply invisible. Null when the row is gone (deleted
 *  message, or the 30 days lapsed) or the file is missing; a missing file is not a turn failure. */
export async function readChatImageBytes(
  db: PostgresClient,
  userId: string,
  imageId: string,
  store: ImageStore,
): Promise<ChatImageBytes | null> {
  return db.withUserScope(userId, (session) => readChatImageBytesInSession(session, imageId, store));
}

/** The same read against a session the caller already holds — a tool handler's turn transaction
 *  (orchestrator/loop.ts) is already user-scoped, and opening a second scope there would put the
 *  read and its follow-up write in different transactions. */
export async function readChatImageBytesInSession(
  session: DbSession,
  imageId: string,
  store: ImageStore,
): Promise<ChatImageBytes | null> {
  const rows = await session.query<{ mime_type: string; sha256: string; file_path: string; vision_image_id: string | null }>(
    `select mime_type, sha256, file_path, vision_image_id
       from chat_message_images
      where image_id = $1 and expires_at > now()`,
    [imageId],
  );
  const row = rows[0];
  if (!row) return null;
  try {
    const { bytes } = await store.read(row.file_path);
    return {
      mimeType: row.mime_type,
      base64: bytes.toString('base64'),
      sha256: row.sha256,
      visionImageId: row.vision_image_id,
    };
  } catch {
    return null;
  }
}

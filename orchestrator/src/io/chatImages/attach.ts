/**
 * @file orchestrator/src/io/chatImages/attach.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — replay stored images onto a turn's history
 * @description
 * Puts the images a chat still owns back in front of the model, and records when a transcription
 * has linked an attachment to the Vision ledger. This is the only module that decides which
 * stored images reach a request; store.ts supplies the rows and bytes, types.ts supplies the
 * budget and the withdrawal note, model.ts computes the cut.
 *
 * The pairing is positional over user messages, content-checked: `messages` is the client-replayed
 * transcript and `stored` is the canonical one, and in the normal case the two agree message for
 * message. A mismatch is skipped rather than guessed at — attaching the wrong photo to a turn is
 * worse than attaching none, and the mismatch can only mean the client is replaying a history the
 * server has since moved past.
 *
 * `canSee` is the resolved connection's vision capability. When false the images are not sent (a
 * provider that cannot read them would reject the request) but they are not silently dropped
 * either: the message gains a note naming the image ids and the tool that can transcribe them.
 * This is the deliberate softening of the old hard 422 — the turn still runs and a receipt still
 * works on a text-only connection.
 *
 * The budget runs over every candidate before any bytes are read, so a long photo-heavy chat never
 * pays for files it is about to withdraw. Which images survive is decided up front and in order;
 * doing it inside the async map would make the counter depend on promise scheduling.
 *
 * @api-declaration
 * linkChatImageToVision(session, imageId, visionImageId) — records a transcription; coalesce, so a
 *   second read never loses the first answer
 * attachStoredImages(deps, ids, messages, stored, canSee) — new history array with images replayed;
 *   the caller's array is never mutated
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, filesystem via store)
 *     state_ownership: []
 *     external_io:     [Postgres, filesystem, io/vision/imageStore.ts]
 */

import type { DbSession, PostgresClient } from '../postgres.js';
import type { LlmMessage } from '../llm/types.js';
import type { StoredChatMessage } from '../chatSessions.js';
import type { ImageStore } from '../vision/imageStore.js';
import { withdrawCount } from './model.js';
import { loadChatImages, readChatImageBytes } from './store.js';
import { IMAGE_WITHDRAWN } from './types.js';
import type { ChatImageIds, ChatImageMeta } from './types.js';

/** Records which ledger row an attachment was transcribed into. coalesce, not overwrite: a second
 *  read must not lose the first answer it produced. */
export async function linkChatImageToVision(
  session: DbSession,
  imageId: string,
  visionImageId: string,
): Promise<void> {
  await session.query(
    'update chat_message_images set vision_image_id = coalesce(vision_image_id, $2) where image_id = $1',
    [imageId, visionImageId],
  );
}

/**
 * Replays stored images onto the history a turn is about to send.
 *
 * Returns a new array; the caller's messages are never mutated, and a chat that never carried a
 * photo assembles byte-identically to before.
 */
export async function attachStoredImages(
  deps: { db: PostgresClient; store: ImageStore },
  ids: ChatImageIds,
  messages: LlmMessage[],
  stored: readonly StoredChatMessage[],
  canSee: boolean,
): Promise<LlmMessage[]> {
  const byMessage = await loadChatImages(deps.db, ids.userId, ids.chatId);
  if (byMessage.size === 0) return messages;

  // Pair stored user messages to the history's user messages, in order, requiring equal content.
  const pending: { index: number; images: ChatImageMeta[] }[] = [];
  let cursor = 0;
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role !== 'user') continue;
    while (cursor < stored.length && stored[cursor]!.role !== 'user') cursor++;
    const match = stored[cursor];
    if (!match) break;
    cursor++;
    if (match.content !== message.content) continue;
    const images = byMessage.get(match.messageId);
    if (images?.length) pending.push({ index, images });
  }
  if (pending.length === 0) return messages;

  // The budget runs over every candidate before any bytes are read, so a long photo-heavy chat
  // never pays for files it is about to withdraw. Which images survive is decided up front and in
  // order; doing it inside the async map would make the counter depend on promise scheduling.
  const flat = pending.flatMap((entry) => entry.images);
  const cut = withdrawCount(flat.map((image) => image.base64Chars));
  let position = 0;
  const plan = pending.map(({ index, images }) => {
    const kept = images.filter(() => position++ >= cut);
    return { index, kept, withdrawn: images.length - kept.length };
  });

  const resolved = await Promise.all(
    plan.map(async ({ index, kept, withdrawn }) => {
      if (kept.length === 0) return { index, text: IMAGE_WITHDRAWN, withdrawn } as const;
      if (!canSee) {
        const named = kept.map((image) => image.imageId).join(', ');
        return {
          index,
          text:
            `[${kept.length} image${kept.length === 1 ? '' : 's'} attached (${named}), but the current model `
            + 'cannot see images. Call read_image with that image id to transcribe it.]',
          withdrawn,
        } as const;
      }
      const loaded = await Promise.all(
        kept.map((image) => readChatImageBytes(deps.db, ids.userId, image.imageId, deps.store)),
      );
      const attachments = loaded.flatMap((image) =>
        image ? [{ mimeType: image.mimeType, base64: image.base64 }] : [],
      );
      return { index, attachments, withdrawn } as const;
    }),
  );

  const updated = messages.slice();
  for (const entry of resolved) {
    const original = updated[entry.index]!;
    // A note explains what happened to anything the message can no longer show: everything, when
    // the whole message was withdrawn or withheld, or just the oldest few when some survived.
    const notes: string[] = [];
    if ('text' in entry && entry.text !== undefined) notes.push(entry.text);
    else if ('attachments' in entry && entry.attachments !== undefined) {
      if (entry.attachments.length > 0) {
        updated[entry.index] = { ...original, images: [...(original.images ?? []), ...entry.attachments] };
      }
      if (entry.withdrawn > 0) {
        notes.push(
          `[${entry.withdrawn} earlier image${entry.withdrawn === 1 ? '' : 's'} on this message `
          + `${entry.withdrawn === 1 ? 'was' : 'were'} removed to reduce the request size. Do not describe `
          + `${entry.withdrawn === 1 ? 'it' : 'them'} from memory; read_image can transcribe `
          + `${entry.withdrawn === 1 ? 'it' : 'them'} again.]`,
        );
      }
    }
    if (notes.length > 0) {
      updated[entry.index] = { ...updated[entry.index]!, content: `${updated[entry.index]!.content}\n\n${notes.join('\n\n')}` };
    }
  }
  return updated;
}

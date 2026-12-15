/**
 * @file orchestrator/src/util/attachmentContext.ts
 * @stamp 2026-07-26
 * @architectural-role Pure Function — splices staged file attachments into a chat turn's messages
 * @description
 * Attached files never get their own message or a fabricated tool-call round — both would need to
 * survive being replayed on every future turn (a persisted chat's `messages` array is rebuilt from
 * the client's own flat history every request, see httpServer.ts's handleChatCompletions), and a
 * synthetic tool_use/tool_result pair a chat-completions client invented — one that never went
 * through a provider's actual tool-calling machinery — is exactly the shape both Anthropic's and
 * OpenAI's own message validation exists to reject. Appending the extracted Markdown directly onto
 * the *latest* user message's content is the smallest change that gets a file's text in front of
 * the model this one turn, without inventing a new message shape either adapter has to understand.
 *
 * This is deliberately never persisted: httpServer.ts calls this only to build the copy of
 * `messages` handed to runTurn — the chat's stored history and its auto-generated title both still
 * derive from the original, un-spliced messages. A file attached to one turn doesn't bloat that
 * chat's history forever; the browser is expected to resend a file's extracted text again if it's
 * still relevant to a later message.
 *
 * attachImagesToLatestUserMessage follows suit for LlmMessage.images: same ephemeral,
 * request-scoped lifecycle, same "find the latest user message, return a new array" shape.
 * Images never touch content/Markdown at all — they ride on the message's own images field,
 * which server/httpServer.ts only ever populates after confirming the resolved LlmProvider's
 * supportsVision is true (principles.md §2 — no silent drop, no guessing).
 *
 * attachTurnImages is the one entry point callers should use for a request's own images: it makes
 * the modality decision in one place. A vision-capable connection gets the bytes; a text-only one
 * gets IMAGES_NOT_VISIBLE_NOTE instead, which names read_image rather than failing the turn. Since
 * 2026-11-05 images are also persisted (db/migrations/0082_chat_message_images.sql) and replayed on
 * later turns by io/chatImages.ts — these helpers still only cover the current turn's bytes, so the
 * replay budget never has to argue with what the user just attached.
 *
 * @api-declaration
 * AttachmentForContext
 * appendAttachmentsToLatestUserMessage(messages, attachments) — returns a new array; the input
 *   array and its messages are never mutated
 * attachImagesToLatestUserMessage(messages, images) — same shape, for LlmMessage.images
 * attachTurnImages(messages, images, canSee) — the above, or the not-visible note when canSee is
 *   false
 * IMAGES_NOT_VISIBLE_NOTE — the note's text
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { buildTruncationBanner, type TruncationMeta } from './truncateForContext.js';
import type { LlmImageAttachment, LlmMessage } from '../io/llm/types.js';

export interface AttachmentForContext {
  filename: string;
  markdown: string;
  truncated?: boolean;
  meta?: TruncationMeta;
}

function formatAttachment(attachment: AttachmentForContext): string {
  const banner = attachment.truncated && attachment.meta ? `\n${buildTruncationBanner(attachment.meta)}` : '';
  return `Attached file: ${attachment.filename}${banner}\n${attachment.markdown}`;
}

function findLastUserIndex(messages: LlmMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === 'user') return i;
  }
  return -1;
}

export function appendAttachmentsToLatestUserMessage(
  messages: LlmMessage[],
  attachments: AttachmentForContext[],
): LlmMessage[] {
  if (attachments.length === 0) return messages;
  const targetIndex = findLastUserIndex(messages);
  if (targetIndex === -1) return messages;

  const block = attachments.map(formatAttachment).join('\n\n');
  const updated = [...messages];
  updated[targetIndex] = {
    ...updated[targetIndex]!,
    content: `${updated[targetIndex]!.content}\n\n${block}`,
  };
  return updated;
}

export function attachImagesToLatestUserMessage(
  messages: LlmMessage[],
  images: LlmImageAttachment[],
): LlmMessage[] {
  if (images.length === 0) return messages;
  const targetIndex = findLastUserIndex(messages);
  if (targetIndex === -1) return messages;

  const updated = [...messages];
  updated[targetIndex] = {
    ...updated[targetIndex]!,
    images: [...(updated[targetIndex]!.images ?? []), ...images],
  };
  return updated;
}

/** A text-only connection cannot be handed image bytes — a provider would reject the request, and
 *  quietly omitting them would let the model claim it had looked (principles.md §2). The note is
 *  the honest middle: it says an image exists, that this model cannot see it, and what can. */
export const IMAGES_NOT_VISIBLE_NOTE =
  'The user attached an image, but the current model cannot see images. Do not describe or guess at '
  + 'its contents. Use read_image to transcribe it, which reads through the Vision connection '
  + 'regardless of this model.';

/** Attaches this turn's images, with the modality decision made here rather than at every call
 *  site: `canSee` false means the connection cannot accept image input, so the turn gets the note
 *  instead of the bytes. */
export function attachTurnImages(
  messages: LlmMessage[],
  images: LlmImageAttachment[],
  canSee: boolean,
): LlmMessage[] {
  if (images.length === 0) return messages;
  if (canSee) return attachImagesToLatestUserMessage(messages, images);
  const targetIndex = findLastUserIndex(messages);
  if (targetIndex === -1) return messages;
  const updated = [...messages];
  updated[targetIndex] = {
    ...updated[targetIndex]!,
    content: `${updated[targetIndex]!.content}\n\n[${IMAGES_NOT_VISIBLE_NOTE}]`,
  };
  return updated;
}

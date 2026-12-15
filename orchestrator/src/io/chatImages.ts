/**
 * @file orchestrator/src/io/chatImages.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the chat image modules
 * @description
 * The public import boundary for chat-attached image bytes, their 30-day window, and the replay
 * budget that decides how many of them reach the model. Files across the orchestrator import these
 * names from this path, so it stays a façade rather than forcing them to care where the
 * implementation moved. This file contains no implementation and must not accumulate any again.
 *
 * The module was one 390-line IO Wrapper, past the §10 budget. It is now split along the seams its
 * own preamble already implied, one role per module under chatImages/:
 *
 *   types.ts   Pure Function — the constants (IMAGE_BYTES_TRIGGER/TARGET, IMAGE_WITHDRAWN) and the
 *              public shapes (ChatImageMeta, NewMessageImage, ChatImageIds, ChatImageBytes)
 *   model.ts   Pure Function — base64Length and withdrawCount, the budget arithmetic
 *   store.ts   IO Wrapper — insertMessageImages/loadChatImages/readChatImageBytes/
 *              readChatImageBytesInSession
 *   attach.ts  IO Wrapper — linkChatImageToVision and attachStoredImages
 *   prune.ts   IO Wrapper — pruneExpiredChatImages and its two-level walk
 *
 * Behaviour and transaction boundaries are unchanged: insertMessageImages still runs in the
 * message's own transaction, reads still open db.withUserScope, prune still deletes rows per user
 * before sweeping files by mtime, and the budget still cuts at 25 MiB down to 15 MiB. The design
 * notes that used to live here moved with the code they describe.
 *
 * @api-declaration
 * IMAGE_BYTES_TRIGGER, IMAGE_BYTES_TARGET, IMAGE_WITHDRAWN
 * insertMessageImages(session, store, ids, images) — rows + files for one message
 * loadChatImages(db, userId, chatId) — messageId -> summary list, no bytes
 * readChatImageBytes(db, userId, imageId, store) — one image's bytes, user-scoped
 * attachStoredImages(deps, ids, messages, stored, canSee) — history with images replayed
 * linkChatImageToVision(session, imageId, visionImageId) — record a transcription
 * pruneExpiredChatImages(db, rootDir) — expired rows deleted, stale files removed
 * withdrawCount(sizes) — how many oldest images the budget drops
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export {
  IMAGE_BYTES_TARGET,
  IMAGE_BYTES_TRIGGER,
  IMAGE_WITHDRAWN,
} from './chatImages/types.js';
export type {
  ChatImageBytes,
  ChatImageIds,
  ChatImageMeta,
  NewMessageImage,
} from './chatImages/types.js';
export { base64Length, withdrawCount } from './chatImages/model.js';
export {
  insertMessageImages,
  loadChatImages,
  readChatImageBytes,
  readChatImageBytesInSession,
} from './chatImages/store.js';
export { attachStoredImages, linkChatImageToVision } from './chatImages/attach.js';
export { pruneExpiredChatImages } from './chatImages/prune.js';

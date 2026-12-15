/**
 * @file orchestrator/src/io/chatImages/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the chat-image constants and public shapes
 * @description
 * The vocabulary every module under chatImages/ shares: the replay budget's two thresholds, the
 * stand-in text a withdrawn image becomes, and the row/summary shapes the store, attach and prune
 * paths pass between them. Nothing here reads Postgres or the filesystem, and nothing computes.
 *
 * The budget is OpenCode's, adopted deliberately (packages/core/src/session/model-request.ts):
 * past 25 MiB of inline base64, drop the oldest images until 15 MiB remain. The hysteresis matters
 * — cutting on every request past the trigger would rewrite the replaced prefix each turn and
 * destroy the provider's prompt cache. A dropped image is never silently absent: it is replaced by
 * IMAGE_WITHDRAWN, which tells the model it once existed and must not be described from memory.
 * Here that note is also an invitation, because read_image can transcribe the same photo from the
 * ledger.
 *
 * @api-declaration
 * IMAGE_BYTES_TRIGGER — inline base64 bytes across a request past which old images are withdrawn
 * IMAGE_BYTES_TARGET — how far down the withdrawal walks once the trigger is crossed
 * IMAGE_WITHDRAWN — the note substituted for an image the budget dropped
 * ChatImageMeta — what a client and a tool call can name without carrying bytes
 * NewMessageImage — an incoming attachment's mime type and base64
 * ChatImageIds — the user/chat pair every scoped read is keyed by
 * ChatImageBytes — one attachment's decoded bytes and ledger link
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

/** Past this much inline base64 across the whole request, old images start being withdrawn. */
export const IMAGE_BYTES_TRIGGER = 25 * 1024 * 1024;
/** How far down to drop once the trigger is crossed. The gap is the prompt-cache hysteresis. */
export const IMAGE_BYTES_TARGET = 15 * 1024 * 1024;

/** The stand-in for an image the budget withdrew. It names the recovery path rather than only
 *  forbidding invention: read_image can transcribe the same photo from the ledger, so the model has
 *  something honest to do besides apologise. */
export const IMAGE_WITHDRAWN =
  '[This image was removed to reduce the request size and is no longer visible. Do not make claims '
  + 'about its contents from memory. If you need it, call read_image to transcribe it again, or ask '
  + 'the user to attach it again.]';

/** What a client (and a tool call) can name without carrying bytes. */
export interface ChatImageMeta {
  imageId: string;
  mimeType: string;
  /** Base64 characters this image costs on the wire. Stored decoded and converted here so the
   *  budget and the row always agree on one number. */
  base64Chars: number;
  /** The Vision ledger row this image was transcribed into, once read_image has run. Null means
   *  "attached but not transcribed" — the normal state for a screenshot the model only looks at. */
  visionImageId: string | null;
}

export interface NewMessageImage {
  mimeType: string;
  base64: string;
}

export interface ChatImageIds {
  userId: string;
  chatId: string;
}

export interface ChatImageBytes {
  mimeType: string;
  base64: string;
  sha256: string;
  visionImageId: string | null;
}

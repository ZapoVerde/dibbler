/**
 * @file orchestrator/src/server/openai.ts
 * @stamp 2026-11-19
 * @architectural-role Pure Function — OpenAI Chat Completions request/response shapes
 * @description
 * The minimal subset of the OpenAI API shape a client like Open WebUI needs from a custom
 * "OpenAI-compatible" connection: chat completions (streaming and non-streaming) and a models
 * list. Dibbler never calls a real OpenAI endpoint — this is only the shape Dibbler's own HTTP
 * server produces so an unmodified OpenAI-shaped client can treat it as a model (the Phase 4
 * decision: Dibbler drives, the chat UI only displays).
 *
 * `attachments` is a Dibbler extension, not part of the OpenAI shape: Dibbler's own frontend
 * calls POST /v1/attachments/extract first to turn a staged file into Markdown, then sends the
 * result here alongside `messages` — httpServer.ts splices it onto the latest user message for
 * this turn only (util/attachmentContext.ts), never persisting it. Clients that never send it
 * (Open WebUI) are completely unaffected.
 *
 * `images` is a second, separate Dibbler extension: unlike `attachments`, an image never goes
 * through POST /v1/attachments/extract at all (there's nothing to extract — principles.md §2
 * puts interpreting an image on the LLM, not a preprocessing step) — the frontend base64-encodes
 * it client-side and sends it straight here. MAX_IMAGES/MAX_IMAGE_BASE64_LENGTH are enforced in
 * the type guard itself so a malformed/oversized request is rejected before httpServer.ts ever
 * builds a message from it; httpServer.ts separately gates on the active connection's
 * LlmProvider.supportsVision before ever calling runTurn. Each image may also carry an optional
 * `thumbnail` (a much smaller client-downscaled preview) — the one part of an image that outlives
 * the turn, persisted with the stored user message so history can show it (30-day TTL, see
 * io/chatSessions.ts) and never sent to the model.
 *
 * @api-declaration
 * isChatCompletionRequestBody(value) — type guard for the incoming request body
 * isIncomingChatMessage / isIncomingAttachment / isIncomingImage — the field-level guards it is
 *   built from, exported so the durable-turn accept lane (chatTurns/model.ts) enforces exactly the
 *   same shape instead of carrying a second copy that can drift
 * MAX_IMAGES_PER_TURN / MAX_IMAGE_BYTES / MAX_IMAGE_BASE64_LENGTH / ALLOWED_IMAGE_MIME_TYPES —
 *   the caps those guards apply, exported for the vision ingest route's identical bound
 * buildChatCompletion / buildChatCompletionChunk / buildModelsList — response builders
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export interface IncomingChatMessage {
  role: string;
  content: string;
}

export interface IncomingAttachment {
  filename: string;
  /** Already-extracted, fenced Markdown from POST /v1/attachments/extract — never raw file bytes. */
  markdown: string;
  truncated?: boolean;
  meta?: { totalChars: number; totalLines: number };
}

export interface IncomingImageThumbnail {
  mimeType: string;
  /** Same raw-base64 shape as IncomingImage.base64, just small. */
  base64: string;
}

export interface IncomingImage {
  mimeType: string;
  /** Raw base64, no "data:...;base64," prefix — client-encoded, never touches
   *  POST /v1/attachments/extract. */
  base64: string;
  /** Dibbler extension: a small, client-downscaled preview persisted with the stored user message
   *  so chat history can show what was attached (io/chatSessions.ts, 30-day TTL). Optional — a
   *  client that sends only the full image still works; nothing is persisted in that case. It is
   *  never replayed to the model, and it is not the image the turn's vision call actually sees. */
  thumbnail?: IncomingImageThumbnail;
}

// Unlike text, an oversized image can only be rejected, never truncated — and per-vendor limits
// differ, so this is a conservative, provider-agnostic ceiling, not any one vendor's actual limit.
// Exported so the vision ingest route (server/vision/visionRoutes.ts) bounds an uploaded photo by
// the same ceiling rather than inventing a second number.
export const MAX_IMAGES_PER_TURN = 4;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
// Reject on the encoded length itself (base64 inflates raw bytes by 4/3) rather than decoding
// first — a cheap string-length check ahead of ever allocating a Buffer for a hostile payload.
export const MAX_IMAGE_BASE64_LENGTH = Math.ceil((MAX_IMAGE_BYTES * 4) / 3);
export const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

// The persisted preview is capped far lower than the image itself: the frontend downscales it to a
// ~160px edge (typically 10-20 KB), so 256 KB is already a generous ceiling for a client that
// hasn't. Same length-before-decode reasoning as MAX_IMAGE_BASE64_LENGTH above.
const MAX_THUMBNAIL_BYTES = 256 * 1024;
const MAX_THUMBNAIL_BASE64_LENGTH = Math.ceil((MAX_THUMBNAIL_BYTES * 4) / 3);
// No image/gif: the frontend redraws the first frame onto a canvas and re-encodes it, so an
// animated format can never reach the persisted-preview path through the real client.
const ALLOWED_THUMBNAIL_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export interface ChatCompletionRequestBody {
  model?: string;
  messages: IncomingChatMessage[];
  stream?: boolean;
  /** Dibbler extension, not part of the OpenAI shape: ties this turn to a persisted chat
   *  session (io/chatSessions.ts) — the session's params/tools apply and the exchange is stored.
   *  Clients that don't send it (Open WebUI) get the original stateless behavior untouched. */
  chat_id?: string;
  /** Dibbler extension: staged files' extracted text, spliced onto the latest user message for
   *  this turn only (util/attachmentContext.ts) — see this file's own preamble. */
  attachments?: IncomingAttachment[];
  /** Dibbler extension: staged images, spliced onto the latest user message for this turn only
   *  (util/attachmentContext.ts) — see this file's own preamble. httpServer.ts separately rejects
   *  the whole turn before runTurn if the active connection isn't vision-capable. */
  images?: IncomingImage[];
}

export function isIncomingChatMessage(value: unknown): value is IncomingChatMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>).role === 'string' &&
    typeof (value as Record<string, unknown>).content === 'string'
  );
}

export function isIncomingAttachment(value: unknown): value is IncomingAttachment {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.filename !== 'string' || typeof v.markdown !== 'string') return false;
  if (v.truncated !== undefined && typeof v.truncated !== 'boolean') return false;
  if (v.meta !== undefined) {
    if (typeof v.meta !== 'object' || v.meta === null) return false;
    const meta = v.meta as Record<string, unknown>;
    if (typeof meta.totalChars !== 'number' || typeof meta.totalLines !== 'number') return false;
  }
  return true;
}

export function isIncomingImageThumbnail(value: unknown): value is IncomingImageThumbnail {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.mimeType !== 'string' || !ALLOWED_THUMBNAIL_MIME_TYPES.has(v.mimeType)) return false;
  return (
    typeof v.base64 === 'string' && v.base64.length > 0 && v.base64.length <= MAX_THUMBNAIL_BASE64_LENGTH
  );
}

export function isIncomingImage(value: unknown): value is IncomingImage {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.mimeType !== 'string' || !ALLOWED_IMAGE_MIME_TYPES.has(v.mimeType)) return false;
  if (typeof v.base64 !== 'string' || v.base64.length === 0 || v.base64.length > MAX_IMAGE_BASE64_LENGTH) {
    return false;
  }
  if (v.thumbnail !== undefined && !isIncomingImageThumbnail(v.thumbnail)) return false;
  return true;
}

export function isChatCompletionRequestBody(value: unknown): value is ChatCompletionRequestBody {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.chat_id !== undefined && typeof v.chat_id !== 'string') return false;
  if (v.attachments !== undefined && !(Array.isArray(v.attachments) && v.attachments.every(isIncomingAttachment))) {
    return false;
  }
  if (v.images !== undefined) {
    if (!Array.isArray(v.images) || v.images.length > MAX_IMAGES_PER_TURN || !v.images.every(isIncomingImage)) {
      return false;
    }
  }
  return Array.isArray(v.messages) && v.messages.every(isIncomingChatMessage);
}

export function buildChatCompletion(model: string, replyContent: string) {
  return {
    id: `chatcmpl-${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      { index: 0, message: { role: 'assistant', content: replyContent }, finish_reason: 'stop' },
    ],
  };
}

export function buildChatCompletionChunk(
  model: string,
  id: string,
  delta: Record<string, unknown>,
  finishReason: string | null,
) {
  return {
    id,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}

export function buildModelsList(modelIds: string[]) {
  const created = Math.floor(Date.now() / 1000);
  return {
    object: 'list',
    data: modelIds.map((id) => ({ id, object: 'model', created, owned_by: 'dibbler' })),
  };
}

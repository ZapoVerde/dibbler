/**
 * @file frontend/src/views/chatImageInput.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — reads browser File objects into the chat wire/thumbnail shapes
 * @description
 * The client-side half of image staging: the fail-fast size/mime caps that mirror the server's
 * own authoritative check, the base64 read the vision turn needs, and the tiny persisted
 * thumbnail. Nothing here decides what an image means or where it is sent — ChatView's attach and
 * send paths own that. Both readers are byte-for-byte moves from ChatView.
 *
 * @api-declaration
 *   MAX_STAGED_IMAGES / MAX_IMAGE_BYTES / ALLOWED_IMAGE_MIME_TYPES — the client-side caps.
 *   WireImage — {mimeType, base64, thumbnail?}, exactly what travels to the server.
 *   readImageAsBase64(file) — data URL prefix stripped; raw base64 only.
 *   makeThumbnail(file) — 160px/webp preview for the persisted message row.
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads File contents and draws to a canvas)
 *     state_ownership: []
 *     external_io:     [browser File API, FileReader, createImageBitmap, Canvas 2D, canvas.toDataURL]
 */

import type { ChatThumbnail } from '../api/types';

export type WireImage = { mimeType: string; base64: string; thumbnail?: ChatThumbnail };

// Mirrors orchestrator/src/server/openai.ts's own MAX_IMAGES_PER_TURN/MAX_IMAGE_BYTES/
// ALLOWED_IMAGE_MIME_TYPES — client-side so an oversized/unsupported image is rejected before a
// round trip, not duplicated logic the server relies on (the server's own check is still
// authoritative; this is a fail-fast convenience, same relationship as other client-side caps in
// this codebase, e.g. handleUploadAttachment.ts's MAX_UPLOAD_BYTES isn't imported by the frontend
// either).
export const MAX_STAGED_IMAGES = 4;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export function readImageAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      // Strip the "data:<mime>;base64," prefix readAsDataURL adds — the wire shape
      // (orchestrator/src/server/openai.ts's IncomingImage) wants raw base64 only.
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error(`failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

// Persisted previews are deliberately tiny — a visual receipt in history, never the image the
// model saw, and every one lives in Postgres for 30 days (db/migrations/0046). 160px on the long
// edge at quality 0.72 stays well under openai.ts's MAX_THUMBNAIL_BYTES even for a busy photo.
// Drawing through a canvas also flattens a GIF to its first frame, which is why the persisted
// format never needs to be animated.
const THUMBNAIL_MAX_EDGE = 160;
const THUMBNAIL_QUALITY = 0.72;

export async function makeThumbnail(file: File): Promise<ChatThumbnail> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, THUMBNAIL_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(`failed to thumbnail ${file.name}`);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    // Read the mime type back off the produced data URL rather than assuming WebP: a browser
    // without WebP encoding silently falls back to PNG, and the server's own guard only accepts a
    // mime that actually matches the bytes.
    const dataUrl = canvas.toDataURL('image/webp', THUMBNAIL_QUALITY);
    return {
      mimeType: dataUrl.slice('data:'.length, dataUrl.indexOf(';')),
      base64: dataUrl.slice(dataUrl.indexOf(',') + 1),
    };
  } finally {
    bitmap.close();
  }
}

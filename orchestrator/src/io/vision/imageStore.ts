/**
 * @file orchestrator/src/io/vision/imageStore.ts
 * @stamp 2026-10-30
 * @architectural-role IO Wrapper — image bytes on disk
 * @description
 * Keeps the source image so the feed can show a thumbnail and a human can answer "why did it read
 * that wrong?" against the actual photo. Files rather than bytea: these are phone photos, and
 * storing them in rows would bloat every backup to make queries marginally simpler.
 *
 * Content-addressed by SHA-256, so the same photo uploaded twice writes one file and the dedupe key
 * already in vision_images names the same bytes. Writes are atomic (temp file then rename) so a
 * crash mid-write can't leave a truncated image that later renders as a broken thumbnail.
 *
 * The MIME type decides the extension, not anything the client claims about the filename.
 *
 * @api-declaration
 * createImageStore(rootDir) — { save(sha256, mimeType, base64) => relative path, read(relPath) }
 *
 * @contract
 *   assertions:
 *     purity:          impure (filesystem)
 *     state_ownership: []
 *     external_io:     [filesystem]
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export interface ImageStore {
  /** Returns a path relative to the store root, suitable for persisting in vision_images.image_path. */
  save(sha256: string, mimeType: string, base64: string): Promise<string>;
  /** Throws if the path escapes the root — the path comes from a DB row, but a DB row is not a
   *  trust boundary once anything else can write to it. */
  read(relPath: string): Promise<{ bytes: Buffer; mimeType: string }>;
}

export function createImageStore(rootDir: string): ImageStore {
  const root = resolve(rootDir);

  function within(path: string): string {
    const absolute = resolve(root, path);
    if (absolute !== root && !absolute.startsWith(root + sep)) {
      throw new Error('image path escapes the vision image directory');
    }
    return absolute;
  }

  return {
    async save(sha256, mimeType, base64) {
      const ext = EXTENSIONS[mimeType];
      if (!ext) throw new Error(`unsupported image type: ${mimeType}`);

      // Two-level fan-out: a flat directory with tens of thousands of files is slow to list and
      // unpleasant to look at.
      const relPath = join(sha256.slice(0, 2), `${sha256}.${ext}`);
      const absolute = within(relPath);
      await mkdir(dirname(absolute), { recursive: true });

      const temp = `${absolute}.${randomUUID()}.tmp`;
      await writeFile(temp, Buffer.from(base64, 'base64'));
      await rename(temp, absolute);
      return relPath;
    },

    async read(relPath) {
      const absolute = within(relPath);
      const ext = absolute.slice(absolute.lastIndexOf('.') + 1).toLowerCase();
      const mimeType = Object.entries(EXTENSIONS).find(([, e]) => e === ext)?.[0] ?? 'application/octet-stream';
      return { bytes: await readFile(absolute), mimeType };
    },
  };
}

/**
 * @file orchestrator/src/io/chatImages/prune.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — expired chat image rows and their orphaned files
 * @description
 * The retention sweep for chat-attached images: delete the rows past their 30-day window, then
 * delete the files nothing has touched since. Rows go first, per user, so a file that is still
 * referenced by another user's live row survives regardless of who was swept first.
 *
 * Files are pruned by mtime, not by reference count. imageStore.save() rewrites the file every time
 * the same photo is attached, so mtime means "last time anyone attached this exact image" — the
 * right question when one content-addressed file can back two users' rows. If nothing has used it
 * in 30 days, no live row points at it either.
 *
 * walk is deliberately two levels deep rather than generally recursive: the layout is known (the
 * fan-out imageStore.ts writes), and bounding the depth stops a misconfigured root (say, `/`) from
 * turning a sweep into a filesystem traversal.
 *
 * @api-declaration
 * pruneExpiredChatImages(db, rootDir) — expired rows deleted, stale files removed; counts of each
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, filesystem)
 *     state_ownership: []
 *     external_io:     [Postgres, filesystem]
 */

import { readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { PostgresClient } from '../postgres.js';

/** Deletes rows past their window, then any file nothing has touched since. Files are walked by
 *  mtime because content-addressed storage cannot be reference-counted safely across users. */
export async function pruneExpiredChatImages(
  db: PostgresClient,
  rootDir: string,
): Promise<{ rows: number; files: number }> {
  const users = await db.withSystemScope((session) =>
    session.query<{ user_id: string }>('select user_id from users'),
  );
  let rows = 0;
  for (const { user_id: userId } of users) {
    rows += await db.withUserScope(userId, async (session) => {
      const deleted = await session.query<{ image_id: string }>(
        'delete from chat_message_images where expires_at <= now() returning image_id',
      );
      return deleted.length;
    });
  }

  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  let files = 0;
  for (const path of await walk(rootDir)) {
    try {
      const info = await stat(path);
      if (info.mtimeMs >= cutoff) continue;
      await unlink(path);
      files++;
    } catch {
      // Vanished between listing and stat (a concurrent prune, a manual cleanup) — nothing to do.
    }
  }
  return { rows, files };
}

/** Every file under rootDir, two levels deep — the fan-out imageStore.ts writes. Deliberately not
 *  a general recursive walk: the layout is known, and bounding the depth stops a misconfigured root
 *  (say, `/`) from turning a sweep into a filesystem traversal. */
async function walk(rootDir: string): Promise<string[]> {
  const found: string[] = [];
  let top: string[];
  try {
    top = await readdir(rootDir);
  } catch {
    return found;
  }
  for (const entry of top) {
    const bucket = join(rootDir, entry);
    let nested: string[];
    try {
      nested = await readdir(bucket);
    } catch {
      continue;
    }
    for (const file of nested) found.push(join(bucket, file));
  }
  return found;
}

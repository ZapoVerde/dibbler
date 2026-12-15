/**
 * @file orchestrator/src/orchestrator/chatImageRetention.ts
 * @stamp 2026-11-10
 * @architectural-role Stateful Owner — owns the 6-hour setInterval timer that runs the chat-attachment retention sweep
 * @description
 * The sibling of chatThumbnailRetention.ts, for full-resolution attachments
 * (db/migrations/0082_chat_message_images.sql). Two things expire, and they are deliberately kept
 * in one sweep so a partial run cannot leave rows and files disagreeing about what still exists:
 *
 *   * rows — the same trick as thumbnails: expires_at is set by the column default, every read
 *     filters on it, so an expired attachment is already invisible before this runs. The sweep just
 *     reclaims the rows.
 *   * files — content-addressed and shared between users, so they are pruned by mtime
 *     (io/chatImages.ts explains why a reference count is the wrong instrument here).
 *
 * A 6-hour cadence matches thumbnails: nothing user-visible depends on the exact timing, and the
 * failure mode of a missed sweep is dead rows and stale files, never an expired image reappearing.
 *
 * @api-declaration
 * runChatImageRetentionSweep(deps) — one sweep, returns {rows, files} removed
 * startChatImageRetentionLoop(deps) — run once at boot, then every 6 hours
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres + filesystem IO; owns the interval timer it starts)
 *     state_ownership: [the setInterval timer this starts]
 *     external_io:     [Postgres, filesystem]
 */

import { log } from '../io/logger.js';
import type { PostgresClient } from '../io/postgres.js';
import { pruneExpiredChatImages } from '../io/chatImages.js';

const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface ChatImageRetentionDeps {
  db: PostgresClient;
  /** The chat attachment root (DIBBLER_CHAT_IMAGE_DIR), walked for stale files. */
  rootDir: string;
}

export function runChatImageRetentionSweep(deps: ChatImageRetentionDeps): Promise<{ rows: number; files: number }> {
  return pruneExpiredChatImages(deps.db, deps.rootDir);
}

export function startChatImageRetentionLoop(deps: ChatImageRetentionDeps): void {
  const tick = () => {
    runChatImageRetentionSweep(deps)
      .then(({ rows, files }) => {
        if (rows > 0 || files > 0) {
          log.info(`chat-image retention: removed ${rows} expired row(s) and ${files} stale file(s)`);
        }
      })
      .catch((err) => log.error('chat-image retention tick failed', err));
  };
  tick();
  setInterval(tick, SWEEP_INTERVAL_MS).unref();
}

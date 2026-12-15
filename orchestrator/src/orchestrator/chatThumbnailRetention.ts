/**
 * @file orchestrator/src/orchestrator/chatThumbnailRetention.ts
 * @stamp 2026-11-10
 * @architectural-role Stateful Owner — owns the 6-hour setInterval timer that runs the chat-thumbnail retention sweep
 * @description
 * Chat thumbnails (db/migrations/0046_chat_message_thumbnails.sql) are the only binary payload
 * Dibbler keeps in Postgres, and they are meant to be temporary: a small visual receipt for an
 * image attached to one turn, not an archive of the workspace's photos. The TTL itself is
 * guaranteed twice over without this loop — expires_at is set by the column default and
 * chatSessions.ts's getChat filters expired rows out — so this exists purely to reclaim the space,
 * where a missed sweep only means dead rows lingering until the next one, never an expired
 * thumbnail becoming visible again.
 *
 * A 6-hour cadence is deliberately slower than chat memory's rolling sync: nothing here is
 * user-visible or correctness-critical, and the table is small (10-20 KB per attached image at
 * household scale), so there is no reason to touch Postgres more often.
 *
 * @api-declaration
 * runChatThumbnailRetentionSweep(chats) — one sweep, returns rows removed
 * startChatThumbnailRetentionLoop(chats) — run once at boot, then every 6 hours
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO; owns the interval timer it starts)
 *     state_ownership: [the setInterval timer this starts]
 *     external_io:     [Postgres]
 */

import { log } from '../io/logger.js';
import type { ChatSessionStore } from '../io/chatSessions.js';

const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function runChatThumbnailRetentionSweep(chats: ChatSessionStore): Promise<number> {
  return chats.pruneExpiredThumbnails();
}

export function startChatThumbnailRetentionLoop(chats: ChatSessionStore): void {
  const tick = () => {
    runChatThumbnailRetentionSweep(chats)
      .then((removed) => {
        if (removed > 0) log.info(`chat-thumbnail retention: removed ${removed} expired thumbnail(s)`);
      })
      .catch((err) => log.error('chat-thumbnail retention tick failed', err));
  };
  tick();
  setInterval(tick, SWEEP_INTERVAL_MS).unref();
}

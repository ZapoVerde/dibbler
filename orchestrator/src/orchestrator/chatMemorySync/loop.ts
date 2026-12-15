/**
 * @file orchestrator/src/orchestrator/chatMemorySync/loop.ts
 * @stamp 2026-11-10
 * @architectural-role Stateful Owner — owns the 30-second setInterval timer that runs the rolling chat-memory sync poll
 * @description
 * The only place the chat-memory sync cadence lives. One immediate tick, then an unref'd interval
 * so a pending timer cannot hold the process open at shutdown; each tick delegates to
 * ./run.ts's runChatMemorySyncTick, which owns every read and write. The timer is the state this
 * module owns — nothing else here decides what is due or how a chat is synced.
 *
 * @api-declaration
 * startChatMemorySyncLoop(deps) — begins polling every POLL_INTERVAL_MS
 *
 * @contract
 *   assertions:
 *     purity:          impure (starts a timer)
 *     state_ownership: [the setInterval timer this starts]
 *     external_io:     []
 */
import { log } from '../../io/logger.js';
import { runChatMemorySyncTick } from './run.js';
import type { ChatMemorySyncDeps } from './types.js';

const POLL_INTERVAL_MS = 30_000; // a rolling digest has no live-conversation urgency — minutes-scale is fine

export function startChatMemorySyncLoop(deps: ChatMemorySyncDeps): void {
  const tick = () => {
    runChatMemorySyncTick(deps).catch((err) => log.error('chat-memory sync tick failed', err));
  };
  tick();
  setInterval(tick, POLL_INTERVAL_MS).unref();
}

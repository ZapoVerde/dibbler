/**
 * @file orchestrator/src/orchestrator/chatThemeLoop.ts
 * @stamp 2026-11-13
 * @architectural-role Stateful Owner — the living-backdrop cursor loop
 * @description
 * Polls the opt-in chats and runs the theme pipeline for the newest assistant message. This is a
 * scheduler, not turn middleware: a slow image generation never delays a reply, a failed paint
 * never fails a turn, and Open WebUI/regenerate paths are covered without each one remembering to
 * call the pipeline.
 *
 * `enabledSessions()` is the only cross-user read and returns no content. The pipeline then opens a
 * user scope for that chat, so RLS is unchanged. A chat is never run twice concurrently; other
 * chats are processed in turn. The interval is env-tunable for a slow/expensive provider.
 *
 * @api-declaration
 *   startChatThemeLoop({ pipeline, store }) — starts the timer and returns a stop function
 *
 * @contract
 *   assertions:
 *     purity:          impure (timer, Postgres, LLM, image provider)
 *     state_ownership: [the timer, the in-flight chat set, the running flag]
 *     external_io:     [Postgres, decision model, LLM, image provider, filesystem]
 */

import { log } from '../io/logger.js';
import type { ChatThemeStore } from '../io/chatThemes/store.js';
import type { ChatThemePipeline } from '../io/chatThemes/pipeline.js';

const DEFAULT_INTERVAL_MS = 15_000;
const MIN_INTERVAL_MS = 5_000;
const MAX_INTERVAL_MS = 300_000;

function intervalFromEnv(): number {
  const raw = Number(process.env.DIBBLER_CHAT_THEME_INTERVAL_MS ?? DEFAULT_INTERVAL_MS);
  if (!Number.isFinite(raw)) return DEFAULT_INTERVAL_MS;
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.trunc(raw)));
}

export interface ChatThemeLoopDeps {
  pipeline: ChatThemePipeline;
  store: ChatThemeStore;
}

export function startChatThemeLoop({ pipeline, store }: ChatThemeLoopDeps): () => void {
  const intervalMs = intervalFromEnv();
  const inFlight = new Set<string>();
  let tickRunning = false;
  let stopped = false;

  async function tick(): Promise<void> {
    if (stopped || tickRunning) return;
    tickRunning = true;
    try {
      const sessions = await store.enabledSessions();
      for (const session of sessions) {
        if (stopped) return;
        if (inFlight.has(session.chatId)) continue;
        inFlight.add(session.chatId);
        try {
          const result = await pipeline.runForChat(session.userId, session.chatId);
          if (result.error) {
            log.warn(`chat theme (${session.chatId}): ${result.error}`);
          }
        } catch (error) {
          log.error(`chat theme (${session.chatId}) failed`, error);
        } finally {
          inFlight.delete(session.chatId);
        }
      }
    } finally {
      tickRunning = false;
    }
  }

  void tick().catch((error) => log.error('chat theme first tick failed', error));
  const timer = setInterval(() => {
    void tick().catch((error) => log.error('chat theme tick failed', error));
  }, intervalMs);
  timer.unref();
  log.info(`chat themes every ${Math.round(intervalMs / 1000)}s`);

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

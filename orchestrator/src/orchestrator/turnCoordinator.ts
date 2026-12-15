/**
 * @file orchestrator/src/orchestrator/turnCoordinator.ts
 * @stamp 2026-11-05
 * @architectural-role Stateful Owner — the workers that own accepted chat turns
 * @description
 * The piece that makes a turn outlive the request that asked for it. `start` runs one accepted
 * turn to settlement in the background, holding its own AbortController; the HTTP connection that
 * accepted it is gone long before the work is. `stop` is the only thing that aborts a worker, and
 * it is a decision the user made rather than a socket that closed.
 *
 * Ownership is split deliberately between this module and io/chatTurns.ts:
 *
 *   - The database owns the *facts*: which turn exists, what status it is in, whether the chat
 *     already has an unfinished one. Those survive a restart because they are rows.
 *   - This module owns the *execution*: which jobs are running in this process right now, and how
 *     to make one stop. Those are gone on restart, and io/chatTurns.ts's `interruptUnfinished`
 *     sweep is what turns the resulting half-finished rows into an honest `interrupted`.
 *
 * `start` claims before it executes. Two concurrent `start` calls for one turn therefore produce
 * exactly one executor: the loser's `claim` returns undefined because the row is already
 * `running`. That is stronger than an in-memory `Map` check and it is what makes a retried accept
 * (same request_id, same turn) unable to run the provider twice.
 *
 * The worker never touches `res` and never imports `node:http` — it is handed a lifecycle that
 * happens to route deltas into the live projection, and the transport is a reader of that
 * projection. This is the whole point of the split (principles.md §7: the interface layer is
 * replaceable).
 *
 * `settle` is idempotent in both directions: the store ignores a second terminal transition, and
 * the projection ignores a second settle. A worker that throws while writing its own completion
 * can therefore be retried without producing two records.
 *
 * @api-declaration
 * createTurnCoordinator({ store, projection, execute, onSettled? }) — TurnCoordinator
 *   start(turn, userId) — claim and run; a no-op when the turn cannot be claimed.
 *   stop(userId, chatId, turnId) — abort the worker and settle the row as 'stopped'.
 *   isRunning(chatId) — whether this process holds a worker for the chat.
 *   ready() — boot sweep: interrupt rows left unfinished by a previous process.
 *   drain() — await every worker (shutdown).
 *
 * @contract
 *   assertions:
 *     purity:          impure (delegated execution + storage)
 *     state_ownership: [the turnId -> worker map]
 *     external_io:     [Postgres via the store, the LLM via the executor]
 */

import { log } from '../io/logger.js';
import type { ChatTurnRecord, ChatTurnStore } from '../io/chatTurns.js';
import type { TurnLiveProjection } from './turnLiveProjection.js';

export interface TurnCoordinatorDeps {
  store: ChatTurnStore;
  projection: TurnLiveProjection;
  /** Runs one claimed turn to a reply. Must honour `signal` and must not write the terminal row
   *  itself — this module owns settlement, so failure and completion take one path. */
  execute(
    turn: ChatTurnRecord,
    userId: string,
    controller: AbortController,
  ): Promise<{ reply: string; reasoning?: string }>;
}

interface Worker {
  controller: AbortController;
  done: Promise<void>;
}

const key = (userId: string, chatId: string, turnId: string) => `${userId}:${chatId}:${turnId}`;

export function createTurnCoordinator({ store, projection, execute }: TurnCoordinatorDeps) {
  const workers = new Map<string, Worker>();

  async function settle(
    userId: string,
    chatId: string,
    turnId: string,
    status: 'completed' | 'failed' | 'stopped' | 'interrupted',
    error?: string,
  ): Promise<void> {
    await store.complete(userId, chatId, turnId, { status, ...(error !== undefined ? { error } : {}) });
    projection.settle(userId, chatId, turnId, status, error);
  }

  return {
    /** Boot sweep. Must run before the HTTP server starts accepting, so a client that reconnects
     *  immediately after a deploy sees the truth rather than a `running` turn nobody owns. */
    async ready(): Promise<void> {
      const interrupted = await store.interruptUnfinished();
      if (interrupted > 0) {
        log.warn('chat turns: interrupted turns left unfinished by the previous process', { interrupted });
      }
    },

    start(turn: ChatTurnRecord, userId: string): void {
      const id = key(userId, turn.chatId, turn.turnId);
      if (workers.has(id) || turn.status !== 'accepted') return;
      const controller = new AbortController();

      const done = Promise.resolve()
        .then(async () => {
          // Claim is the real gate: a duplicate start for the same turn loses here and returns.
          const claimed = await store.claim(userId, turn.chatId, turn.turnId);
          if (!claimed) return;
          projection.begin(userId, claimed.chatId, claimed.turnId);
          projection.phase(userId, claimed.chatId, claimed.turnId, 'running');

          try {
            await execute(claimed, userId, controller);
            if (controller.signal.aborted) {
              await settle(userId, claimed.chatId, claimed.turnId, 'stopped');
              return;
            }
            // The reply itself was persisted by the executor; settling here only records that the
            // turn is over. A reattaching client compares the projection's visibleText with the
            // saved row when it refreshes canonical state.
            projection.phase(userId, claimed.chatId, claimed.turnId, 'completed');
            await settle(userId, claimed.chatId, claimed.turnId, 'completed');
          } catch (err) {
            // A Stop is a decision, not a failure — the same three-way split the synchronous path
            // made (server/httpServer.ts: aborted → 499/'Stopped', else → 500/message).
            const aborted = isAbortError(err);
            const message = err instanceof Error ? err.message : String(err);
            if (aborted) {
              log.info('chat turn stopped', { chatId: claimed.chatId, turnId: claimed.turnId });
              await settle(userId, claimed.chatId, claimed.turnId, 'stopped');
            } else {
              log.error(`chat turn failed for user ${userId}`, err);
              await settle(userId, claimed.chatId, claimed.turnId, 'failed', message);
            }
          }
        })
        .catch(async (err) => {
          // Only reachable if the claim/settle writes themselves failed. Still attempt to record
          // it: a turn stuck in 'running' is worse than one recorded as failed.
          log.error('chat turn worker ended without settling', { turnId: turn.turnId, err });
          await settle(userId, turn.chatId, turn.turnId, 'failed', String(err)).catch((failure) =>
            log.error('chat turn: failed to record a failed worker', failure),
          );
        })
        .finally(() => {
          if (workers.get(id)?.controller === controller) workers.delete(id);
        });

      workers.set(id, { controller, done });
    },

    async stop(userId: string, chatId: string, turnId: string): Promise<ChatTurnRecord | undefined> {
      const worker = workers.get(key(userId, chatId, turnId));
      if (!worker) return store.get(userId, chatId, turnId);
      // Settlement runs from the worker's own catch once the abort lands, so the row and the
      // projection are written in one place. Aborting first means a provider that finishes during
      // the abort still cannot be reported as completed.
      worker.controller.abort();
      await worker.done;
      return store.get(userId, chatId, turnId);
    },

    isRunning(chatId: string): boolean {
      for (const [id, worker] of workers) {
        if (id.includes(`:${chatId}:`) && !worker.controller.signal.aborted) return true;
      }
      return false;
    },

    async drain(): Promise<void> {
      await Promise.allSettled([...workers.values()].map((worker) => worker.done));
    },
  };
}

export type TurnCoordinator = ReturnType<typeof createTurnCoordinator>;

/** Structural, deliberately: a provider may reject with a DOMException that is not an Error
 *  subclass, and both mean the same thing here (orchestrator/turnAbort.ts's isAbortError). */
function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

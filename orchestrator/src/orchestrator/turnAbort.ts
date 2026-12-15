/**
 * @file orchestrator/src/orchestrator/turnAbort.ts
 * @stamp 2026-10-21
 * @architectural-role Stateful Owner — the in-flight AbortControllers a Stop button (or a dropped
 * client) reaches for, keyed by task id
 * @description
 * runTurn (loop.ts) is the only thing that registers a turn's own controller; this module owns the
 * map that makes it findable from outside the turn, so an HTTP handler can cancel work it started
 * without threading a controller back through every layer. A turn can have more than one
 * controller registered under the same taskId — a retried request or a routine waking while an
 * earlier attempt is still unwinding are both real — so abortTurn cancels every one of them rather
 * than guessing which attempt the caller meant. In-memory only and single-process scoped, same as
 * turnStatus.ts: a lost registration on restart is fine, because the turn it pointed at died with
 * the process (principles.md §1 has no stake in it).
 *
 * The map holds only controllers a caller did not supply. A caller that passes its own
 * RunTurnOptions.signal owns that controller's lifecycle, so runTurn deliberately does not
 * register it here — abortTurn(taskId) then has nothing to cancel, and that is correct: the caller
 * already holds the handle. unregisterTurnAbort removes exactly the controller it was given, never
 * every controller for the key, so one attempt finishing cannot cancel another still running.
 *
 * isAbortError is structural on purpose: a fetch may reject with a DOMException that is not an
 * Error subclass, a provider may surface a plain transport error carrying name 'AbortError', and
 * both mean the same thing to the caller. Checking `instanceof Error` first would silently
 * misclassify the DOMException case.
 *
 * isTurnActive answers "is anything still running for this task id" without exposing the map,
 * which is what the status side channel (server/httpServer.ts's GET /v1/chat/status) needs so a
 * frontend can tell a turn that is genuinely in flight from one that already finished — abortTurn's
 * boolean can't answer that, since it both mutates and reports on a *different* fact (whether it
 * found something to abort). It is deliberately read-only: no consumer outside this module ever
 * holds a controller it didn't create.
 *
 * @api-declaration
 * registerTurnAbort(taskId) — creates a controller, registers it under taskId, returns it
 * unregisterTurnAbort(taskId, controller) — removes that one controller; deletes the key when it
 *   was the last one
 * abortTurn(taskId) — aborts every controller registered for taskId; false when none are
 *   registered, true otherwise
 * isTurnActive(taskId) — true while at least one controller is registered under taskId
 * isAbortError(err) — whether err is abort-shaped (name === 'AbortError'), Error or not
 *
 * @contract
 *   assertions:
 *     purity:          impure (owns the map)
 *     state_ownership: [the taskId -> Set<AbortController> map]
 *     external_io:     []
 */

const controllers = new Map<string, Set<AbortController>>();

export function registerTurnAbort(taskId: string): AbortController {
  const controller = new AbortController();
  const registered = controllers.get(taskId);
  if (registered) {
    registered.add(controller);
  } else {
    controllers.set(taskId, new Set([controller]));
  }
  return controller;
}

export function unregisterTurnAbort(taskId: string, controller: AbortController): void {
  const registered = controllers.get(taskId);
  if (!registered) return;
  registered.delete(controller);
  if (registered.size === 0) controllers.delete(taskId);
}

export function abortTurn(taskId: string): boolean {
  const registered = controllers.get(taskId);
  if (!registered || registered.size === 0) return false;
  for (const controller of registered) controller.abort();
  return true;
}

export function isTurnActive(taskId: string): boolean {
  const registered = controllers.get(taskId);
  return registered !== undefined && registered.size > 0;
}

export function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

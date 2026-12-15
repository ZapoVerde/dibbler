/**
 * @file orchestrator/src/server/regenerate/model.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — classifies a regeneration failure into the reply's status,
 *   abort flag and message
 * @description
 * The one piece of regeneration that decides anything rather than doing anything: mapping an
 * unknown thrown value to the { status, aborted, message } triple the handler reports. It moved
 * here verbatim from server/handleRegenerate.ts so the handler is the only place that talks to a
 * response. It does no IO and knows nothing about the response — finishWithError in ./handler.ts
 * is what turns this shape into an HTTP status or an SSE error frame.
 *
 * @api-declaration
 * failureInfo(err) — { status: 500, aborted: false, message } for a genuine failure (provider,
 *   store, or a vanished target); the message is the Error's own or String(err)
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

/** A genuine failure (provider, store, or a vanished target) as the 500/`aborted:false` pair — the
 *  shape that must never be confused with a Stop at the client. */
export function failureInfo(err: unknown): { status: number; aborted: boolean; message: string } {
  return { status: 500, aborted: false, message: err instanceof Error ? err.message : String(err) };
}

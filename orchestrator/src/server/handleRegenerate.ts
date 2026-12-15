/**
 * @file orchestrator/src/server/handleRegenerate.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the regenerate modules
 * @description
 * The public import boundary for regenerating one persisted assistant reply. chatRoutes.ts imports
 * these names from this path, so the split moved the implementation into ./regenerate/ and left
 * this file as a two-line re-export rather than forcing the caller to care where it went. It
 * contains no implementation and must not accumulate any again.
 *
 * The module was one 318-line Orchestrator mixing pure shapes and a pure failure classification
 * with the response-writing sequence. It is now split along that seam:
 *
 *   regenerate/types.ts    Pure Function — RegenerateDeps, RegenerateArgs, RegenerateResult
 *   regenerate/model.ts    Pure Function — failureInfo, the status/aborted/message mapping
 *   regenerate/handler.ts  Orchestrator — regenerateChatMessage and finishWithError, the one place
 *                          a regeneration ends without a variant
 *
 * Behaviour is unchanged: same status codes, same streaming and abort semantics, same JSON error
 * bodies, same event order. finishWithError stayed with the handler because it writes to the
 * response, which is exactly what model.ts must not do.
 *
 * @api-declaration
 * Same names as before the split: the RegenerateDeps / RegenerateArgs / RegenerateResult types and
 * regenerateChatMessage(args), which runs one regeneration to completion
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */
export type { RegenerateArgs, RegenerateDeps, RegenerateResult } from './regenerate/types.js';
export { regenerateChatMessage } from './regenerate/handler.js';

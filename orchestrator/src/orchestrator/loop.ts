/**
 * @file orchestrator/src/orchestrator/loop.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the turn loop modules
 * @description
 * The split moved the turn loop into ./loop/: the public shapes in types.ts, the message/log
 * adapters in model.ts, and the loop itself in runTurn.ts. This file only composes them back into
 * the surface agentRoutineDispatch.ts, server/handleChatCompletions.ts, server/handleRegenerate.ts
 * and server/chatTurnExecution.ts already import, so no caller had to change.
 *
 * It deliberately holds no code of its own. Anything added here would re-blend the roles the split
 * separated; put new behaviour in the module that owns it and re-export the name.
 *
 * The tools-present path that injects the budget and chart notes lives in ./loop/runTurn.ts, which
 * is where a reviewer should read it — and where verify-charts.mjs now checks for it.
 *
 * @api-declaration
 * Same names as before the split: the RunTurnOptions / RunTurnResult types and runTurn(options),
 * which drives one user message through to a final chat reply
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */
export type { RunTurnOptions, RunTurnResult } from './loop/types.js';
export { runTurn } from './loop/runTurn.js';

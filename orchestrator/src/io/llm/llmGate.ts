/**
 * @file orchestrator/src/io/llm/llmGate.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the LLM gate modules
 * @description
 * The public import boundary for the one seam principles.md §14 requires every LLM call to pass
 * through. server/chatTurnPreparation.ts, bootstrap/modelRuntime.ts, server/connections/test.ts,
 * orchestrator/chatMemorySync.ts and io/decisionModels/provider.ts import
 * createGatedLlmProvider from this path, so the path and its export names stay as they were; it
 * contains no implementation and must not accumulate any again.
 *
 * The gate was one 339-line IO Wrapper, over the §10 budget. It is now split along the seams its
 * own preamble already implied, one role per module under llmGate/:
 *
 *   types.ts    Pure Function — GatedLlmOptions, the lazy fallback resolver a caller may supply
 *   model.ts    Pure Function — identityOf (which connection/model answered) and jobIdOf (the
 *               routine's taskId as the row's jobId); the derivations every llm_calls row uses
 *   logging.ts  IO Wrapper — logSuccess, logError, logRefused: one llm_calls row per attempt, with
 *               the metering buckets on success and null metering plus a reason otherwise
 *   gate.ts     IO Wrapper — gateCall, the §14 context assertion, cap preflight, breaker and
 *               failover logic, and createGatedLlmProvider that wraps a provider in it
 *
 * Behaviour is unchanged: the same metering fields, the same three row shapes, the same refusal
 * text and the same call-context assertion. Only createGatedLlmProvider and GatedLlmOptions are
 * exported from this path, exactly as before — gateCall, identityOf, jobIdOf and the loggers stay
 * internal to llmGate/.
 *
 * @api-declaration
 * GatedLlmOptions — { resolveFallback?: () => Promise<LlmProvider | undefined> }
 * createGatedLlmProvider(base, db, settings, options?) — returns an LlmProvider wrapping base;
 *   complete() always present, completeStream() present only when base has it
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export { type GatedLlmOptions } from './llmGate/types.js';
export { createGatedLlmProvider } from './llmGate/gate.js';

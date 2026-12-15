/**
 * @file orchestrator/src/io/decisionModels/index.ts
 * @stamp 2026-10-28
 * @architectural-role IO Wrapper — public Decision Model surface
 * @description
 * General-availability exports: any feature can create a decision provider from a stored model
 * and call decide() with typed questions. The email classifier is the first consumer.
 *
 * @api-declaration
 *   createDecisionModelStore, createDecisionModelProvider, OPENROUTER_DECISIONS_MODEL, types
 *
 * @contract
 *   assertions:
 *     purity:          impure (re-exports modules that do IO)
 *     state_ownership: []
 *     external_io:     []
 */

export * from './types.js';
export { createDecisionModelStore } from './store.js';
export { createDecisionModelProvider, type CredentialResolver, type DecisionModelRuntimeDeps } from './provider.js';
export { buildDecisionMessages, parseDecisionJson, createLlmDecisionProvider } from './llmDecisionProvider.js';
export {
  OPENROUTER_DECISIONS_URL,
  OPENROUTER_DECISIONS_MODEL,
  createOpenRouterDecisionsDecisionProvider,
} from './openRouterDecisions.js';

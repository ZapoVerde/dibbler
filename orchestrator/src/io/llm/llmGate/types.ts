/**
 * @file orchestrator/src/io/llm/llmGate/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the public option type for the LLM gate
 * @description
 * The one contract a caller of createGatedLlmProvider supplies beyond the wrapped provider, the
 * database and the settings store: a lazy resolver for the fallback connection. Moved verbatim out
 * of io/llm/llmGate.ts when that file was split, because the option shape and the behaviour that
 * honours it are different roles — a declaration here, IO in ./gate.ts.
 *
 * `resolveFallback` is a thunk rather than a provider so the fallback is only built when the
 * primary actually fails (or its breaker is already open). Nothing in this module runs; it is
 * types only, and the type erases at compile time.
 *
 * @api-declaration
 * GatedLlmOptions — { resolveFallback?: () => Promise<LlmProvider | undefined> }
 *
 * @contract
 *   assertions:
 *     purity:          pure (type declaration only; no runtime code)
 *     state_ownership: []
 *     external_io:     []
 */

import type { LlmProvider } from '../types.js';

export interface GatedLlmOptions {
  /** Resolved only after the primary fails (or is known circuit-open), never on the happy path. */
  resolveFallback?: () => Promise<LlmProvider | undefined>;
}

/**
 * @file orchestrator/src/io/embeddings/degrade.ts
 * @stamp 2026-11-13
 * @architectural-role Pure Function — the shared "no embeddings, keep going" decision
 * @description
 * Every consumer that treats a vector as an annotation rather than the artefact itself needs the
 * same narrow rule: a configuration absence degrades, any other failure propagates. Copying that
 * rule into each caller is how one of them eventually catches too much and silently drops vectors
 * during an outage. This makes the decision one function, beside the capability it is about.
 *
 * `embedBatchesOrNull` is the shape consumers use after 0127: a write embeds once per space (the
 * active one plus an open transfer target), so the result is batches rather than one vector array.
 * `embedOrNull` stays for a single provider — verifications and any caller that deliberately owns
 * one adapter. Both return the configuration error so the caller can log with its own context
 * (which chat, which document) without this module owning a logger or knowing what a chat is.
 *
 * @api-declaration
 * embedOrNull(provider, texts) — vectors, or null plus the configuration error that prevented them
 * embedBatchesOrNull(runtime, texts) — per-space batches, or null plus the configuration error
 *
 * @contract
 *   assertions:
 *     purity:          impure (delegates to the injected provider/runtime; owns no IO itself)
 *     state_ownership: []
 *     external_io:     []
 */

import { isEmbeddingsUnavailable, type EmbeddingsUnavailableError } from './errors.js';
import type { EmbeddingProvider } from './types.js';
import type { EmbeddedBatch, EmbeddingRuntime } from '../embeddingSpaces/types.js';

export type EmbeddingsDegradeResult =
  | { vectors: number[][]; reason: null }
  | { vectors: null; reason: EmbeddingsUnavailableError };

export type EmbeddingsBatchDegradeResult =
  | { batches: EmbeddedBatch[]; reason: null }
  | { batches: null; reason: EmbeddingsUnavailableError };

export async function embedOrNull(provider: EmbeddingProvider, texts: string[]): Promise<EmbeddingsDegradeResult> {
  try {
    return { vectors: await provider.embedDocuments(texts), reason: null };
  } catch (err) {
    if (isEmbeddingsUnavailable(err)) return { vectors: null, reason: err };
    // A timeout, a 5xx, a malformed response — those are worth retrying with vectors intact, so
    // they keep the caller's existing failure path instead of being recorded as "not configured".
    throw err;
  }
}

export async function embedBatchesOrNull(
  runtime: EmbeddingRuntime,
  texts: string[],
): Promise<EmbeddingsBatchDegradeResult> {
  try {
    return { batches: await runtime.embedDocuments(texts), reason: null };
  } catch (err) {
    if (isEmbeddingsUnavailable(err)) return { batches: null, reason: err };
    throw err;
  }
}

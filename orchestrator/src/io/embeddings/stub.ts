/**
 * @file orchestrator/src/io/embeddings/stub.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — deterministic EmbeddingProvider for local verification, never
 * selected by the space runtime's provider dispatch (dev/test only)
 * @description
 * Same reasoning as io/llm/stub.ts: no live Voyage key is available in the sandbox this was
 * built in. Produces a fixed-length vector deterministically derived from each input string
 * (not random) so a verification script can assert the same text always embeds to the same
 * vector, and different text embeds differently — real embedding behavior a plugin's calling
 * code actually depends on, without calling out to Voyage.
 *
 * It obeys the same unit-normalisation contract as the real adapters, because a verify that
 * bypassed it would not exercise the rule the production ranking depends on.
 *
 * @api-declaration
 * createStubEmbeddingProvider(dimension) — returns an EmbeddingProvider
 *
 * @contract
 *   assertions:
 *     purity:          impure (interface parity with real providers; the embed function itself
 *                       is pure per-call)
 *     state_ownership: []
 *     external_io:     []
 */

import { normaliseVector } from './normalise.js';
import type { EmbeddingProvider } from './types.js';

function hashToUnitVector(text: string, dimension: number): number[] {
  const vector = new Array(dimension).fill(0);
  for (let i = 0; i < text.length; i++) {
    vector[i % dimension] += text.charCodeAt(i);
  }
  return normaliseVector(vector);
}

export function createStubEmbeddingProvider(dimension: number): EmbeddingProvider {
  return {
    name: 'stub',
    dimension,
    async embedDocuments(texts: string[]): Promise<number[][]> {
      return texts.map((t) => hashToUnitVector(t, dimension));
    },
    async embedQuery(text: string): Promise<number[]> {
      return hashToUnitVector(text, dimension);
    },
    async embed(texts: string[]): Promise<number[][]> {
      return texts.map((t) => hashToUnitVector(t, dimension));
    },
  };
}

/** A minimal in-memory EmbeddingRuntime for verifications that only need HttpServerDeps' shape.
 *  It is deliberately not an admin store: a script that exercises space activation uses the real
 *  service against a fake pool, so it cannot accidentally pass by stubbing the thing under test. */
export function createStubEmbeddingRuntime(options: { spaceId?: string; dimension?: number } = {}): import('../embeddingSpaces/types.js').EmbeddingRuntime {
  const spaceId = options.spaceId ?? '00000000-0000-4000-8000-000000000001';
  const dimension = options.dimension ?? 8;
  const provider = createStubEmbeddingProvider(dimension);
  const row = {
    space_id: spaceId,
    name: 'stub',
    provider: 'voyage',
    model: 'stub',
    dimension,
    status: 'active' as const,
    created_at: new Date().toISOString(),
    activated_at: new Date().toISOString(),
  };
  return {
    async activeSpace() {
      return row;
    },
    async embedQuery(text: string) {
      return { spaceId, vector: await provider.embedQuery(text) };
    },
    async embedDocuments(texts: string[]) {
      return [{ spaceId, vectors: await provider.embedDocuments(texts) }];
    },
    async writeVectors() {
      // No storage: verifications that need to assert the write use a fake DbSession and the real
      // service, not this fixture.
    },
  };
}

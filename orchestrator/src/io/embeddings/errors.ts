/**
 * @file orchestrator/src/io/embeddings/errors.ts
 * @stamp 2026-11-13
 * @architectural-role Pure Function — the one embeddings failure a caller may degrade on
 * @description
 * A deployment with no Voyage key and a Voyage outage are not the same failure. The first is a
 * supported state: documents still save and read, lexical search still answers, and only the
 * semantic acceleration is missing. The second is transient and deserves a retry rather than being
 * quietly recorded as "no embeddings". Callers that can degrade need to tell the two apart without
 * matching on a message, so the configuration case gets a class of its own and everything else
 * stays an ordinary Error.
 *
 * @api-declaration
 * EmbeddingsUnavailableError — thrown when the deployment has no usable embeddings configuration
 * isEmbeddingsUnavailable(err) — true for that class, false for every other failure
 *
 * @contract
 *   assertions:
 *     purity:          pure (a value type and a predicate)
 *     state_ownership: []
 *     external_io:     []
 */

export class EmbeddingsUnavailableError extends Error {
  readonly code = 'EMBEDDINGS_UNAVAILABLE';

  constructor(message: string) {
    super(message);
    this.name = 'EmbeddingsUnavailableError';
  }
}

export function isEmbeddingsUnavailable(err: unknown): err is EmbeddingsUnavailableError {
  return err instanceof EmbeddingsUnavailableError;
}

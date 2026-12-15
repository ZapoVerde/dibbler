/**
 * @file orchestrator/src/io/embeddings/normalise.ts
 * @stamp 2026-11-13
 * @architectural-role Pure Function — the one normalisation rule every adapter obeys
 * @description
 * Both hybrid searches rank with pgvector's `<->` (L2), which is cosine-equivalent only while every
 * vector is unit length. Voyage's models happen to return unit vectors; a second provider may not,
 * and a query vector that is not normalised ranks differently from the stored documents it is
 * compared against. Rather than make each adapter remember a vendor fact, the contract is stated
 * here and applied by every adapter (and by the space runtime's stub/test providers).
 *
 * Normalising an already-unit vector is a no-op to floating-point tolerance, so there is no flag
 * that can drift: every adapter calls this and the space stores only what came out.
 *
 * A zero vector has no direction to normalise. It is rejected here rather than divided by zero and
 * sent to Postgres as NaNs, where the failure would be a confusing `invalid input syntax`.
 *
 * @api-declaration
 * normaliseVector(vector) — a unit-length copy; throws for a zero, empty or non-finite vector
 * normaliseVectors(vectors) — normaliseVector applied in order
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export function normaliseVector(vector: readonly number[]): number[] {
  if (vector.length === 0) throw new Error('embedding vector is empty');
  let sum = 0;
  for (const value of vector) {
    if (!Number.isFinite(value)) throw new Error('embedding vector contains a non-finite value');
    sum += value * value;
  }
  const magnitude = Math.sqrt(sum);
  if (magnitude === 0) throw new Error('embedding vector has zero magnitude and no direction');
  return vector.map((value) => value / magnitude);
}

export function normaliseVectors(vectors: readonly (readonly number[])[]): number[][] {
  return vectors.map(normaliseVector);
}

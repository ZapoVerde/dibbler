/**
 * @file orchestrator/src/io/embeddings/types.ts
 * @stamp 2026-11-13
 * @architectural-role Pure Function — shared types only, no behavior
 * @description
 * Mirrors io/llm/types.ts: the seam so no code outside io/embeddings/ knows which embeddings
 * vendor is behind it, per the spirit of principles.md §6 extended to this capability.
 *
 * Search splits the two directions on purpose. `embedQuery` is one string and may use a provider's
 * query-side mode (Voyage's `input_type: query`); `embedDocuments` is a batch because ingestion
 * embeds many chunks per run. Both promise UNIT-NORMALISED vectors. That promise is what lets
 * pgvector's `<->` (L2) stand in for cosine: with unit vectors, L2 ordering is cosine ordering. It
 * is also the one rule a second adapter must not get wrong, because both searches use `<->` and
 * only one provider happened to normalise already (io/embeddings/normalise.ts).
 *
 * The deprecated `embed` alias stays so existing callers compiled against the old shape keep
 * working while the two directions are rolled out; new code must name one of the two.
 *
 * @api-declaration
 * EmbeddingProvider.embedDocuments(texts) — one unit vector per input, same order, same length
 * EmbeddingProvider.embedQuery(text) — one unit vector for a query
 * EmbeddingProvider.embed(texts) — deprecated alias for embedDocuments
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */

export interface EmbeddingProvider {
  readonly name: string;
  readonly dimension: number;
  /** Documents for storage. One unit-normalised vector per input text, in the same order. */
  embedDocuments(texts: string[]): Promise<number[][]>;
  /** A search query. One unit-normalised vector. */
  embedQuery(text: string): Promise<number[]>;
  /** @deprecated Use embedDocuments or embedQuery — kept for the pre-0127 call shape. */
  embed(texts: string[]): Promise<number[][]>;
}

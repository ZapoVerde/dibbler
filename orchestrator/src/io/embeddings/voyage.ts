/**
 * @file orchestrator/src/io/embeddings/voyage.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — EmbeddingProvider adapter for the Voyage AI embeddings API
 * @description
 * Voyage's general-purpose models (voyage-3-large included) don't support every dimension —
 * output_dimension is one of a fixed set the model allows, not an arbitrary integer. This
 * adapter takes the dimension as required config rather than guessing or hardcoding one, and
 * verifies every returned embedding actually has that length before handing it back — a silent
 * mismatch here would otherwise surface as a confusing Postgres error deep inside an insert.
 *
 * Voyage distinguishes the two retrieval directions with `input_type`: `document` when storing a
 * passage, `query` when searching for one. Using the wrong side is a quiet recall regression, so
 * the adapter's two methods set it rather than letting callers choose. The vectors are normalised
 * here too (io/embeddings/normalise.ts) — Voyage already returns unit vectors, but the contract is
 * every adapter's, not this one's.
 *
 * Uses httpRetry.ts's fetchWithRetry rather than a bare fetch — this was the one outbound call in
 * the app that wasn't already on that policy, and it hit exactly the failure mode httpRetry.ts
 * documents (a bare `TypeError: fetch failed` on a long-idle keep-alive socket), confirmed live
 * during a documents-plugin ingest_url smoke test.
 *
 * @api-declaration
 * createVoyageEmbeddingProvider(config: VoyageConfig) — config.apiKey, config.model,
 *   config.outputDimension all required and read from the embedding space row
 *
 * @contract
 *   assertions:
 *     purity:          impure (network call)
 *     state_ownership: []
 *     external_io:     [Voyage AI embeddings API]
 */

import { fetchWithRetry } from '../httpRetry.js';
import { normaliseVectors } from './normalise.js';
import type { EmbeddingProvider } from './types.js';

export interface VoyageConfig {
  apiKey: string;
  model: string;
  outputDimension: number;
  baseUrl?: string;
}

interface VoyageResponse {
  data: { embedding: number[]; index: number }[];
}

export function createVoyageEmbeddingProvider(config: VoyageConfig): EmbeddingProvider {
  const baseUrl = config.baseUrl ?? 'https://api.voyageai.com';

  async function embedWithInputType(texts: string[], inputType: 'document' | 'query'): Promise<number[][]> {
    if (texts.length === 0) return [];

    const response = await fetchWithRetry(`${baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        input: texts,
        model: config.model,
        output_dimension: config.outputDimension,
        input_type: inputType,
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Voyage AI API error ${response.status}: ${body}`);
    }

    const payload = (await response.json()) as VoyageResponse;
    const vectors = [...payload.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);

    const wrongLength = vectors.find((v) => v.length !== config.outputDimension);
    if (wrongLength) {
      throw new Error(
        `Voyage AI returned a ${wrongLength.length}-dim embedding but output_dimension=${config.outputDimension} was requested — model "${config.model}" may not support that dimension`,
      );
    }

    return normaliseVectors(vectors);
  }

  return {
    name: 'voyage',
    dimension: config.outputDimension,
    async embedDocuments(texts: string[]): Promise<number[][]> {
      return embedWithInputType(texts, 'document');
    },
    async embedQuery(text: string): Promise<number[]> {
      const [vector] = await embedWithInputType([text], 'query');
      return vector!;
    },
    async embed(texts: string[]): Promise<number[][]> {
      return embedWithInputType(texts, 'document');
    },
  };
}

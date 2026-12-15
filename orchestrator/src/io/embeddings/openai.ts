/**
 * @file orchestrator/src/io/embeddings/openai.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — EmbeddingProvider adapter for OpenAI's embeddings API
 * @description
 * The second adapter, and the reason io/embeddings/types.ts now promises unit-normalised vectors
 * for both directions: a provider switch must not quietly change what `<->` ranks. OpenAI's
 * `/v1/embeddings` is a single batch call for documents and queries alike, so this adapter is
 * smaller than Voyage's; `dimensions` is sent only for the `text-embedding-3-*` family, which is
 * the family that accepts it. Sending it to an older model is a 400, not a silent coerce.
 *
 * The configured dimension is still required and verified on the way out. The space row stores the
 * width every vector in that space must have, and a return value of a different length would be
 * caught here rather than by a cross-space distance error later.
 *
 * A custom base URL is supported for OpenAI-compatible embedding endpoints without pretending the
 * provider is a different kind; the space's `provider` column remains `openai`.
 *
 * @api-declaration
 * createOpenAiEmbeddingProvider(config: OpenAiEmbeddingConfig) — config.apiKey, config.model,
 *   config.outputDimension required; config.baseUrl optional
 *
 * @contract
 *   assertions:
 *     purity:          impure (network call)
 *     state_ownership: []
 *     external_io:     [OpenAI embeddings API]
 */

import { fetchWithRetry } from '../httpRetry.js';
import { normaliseVectors } from './normalise.js';
import type { EmbeddingProvider } from './types.js';

export interface OpenAiEmbeddingConfig {
  apiKey: string;
  model: string;
  outputDimension: number;
  baseUrl?: string;
}

interface OpenAiResponse {
  data: { embedding: number[]; index: number }[];
}

export function createOpenAiEmbeddingProvider(config: OpenAiEmbeddingConfig): EmbeddingProvider {
  const baseUrl = (config.baseUrl ?? 'https://api.openai.com').replace(/\/+$/, '');
  const sendsDimensions = /^text-embedding-3-/.test(config.model);

  async function embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];

    const body: Record<string, unknown> = {
      input: texts,
      model: config.model,
      encoding_format: 'float',
    };
    if (sendsDimensions) body.dimensions = config.outputDimension;

    const response = await fetchWithRetry(`${baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const responseBody = await response.text();
      throw new Error(`OpenAI embeddings API error ${response.status}: ${responseBody}`);
    }

    const payload = (await response.json()) as OpenAiResponse;
    const vectors = [...payload.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);

    const wrongLength = vectors.find((v) => v.length !== config.outputDimension);
    if (wrongLength) {
      throw new Error(
        `OpenAI returned a ${wrongLength.length}-dim embedding but ${config.outputDimension} was requested for model "${config.model}"`,
      );
    }

    return normaliseVectors(vectors);
  }

  return {
    name: 'openai',
    dimension: config.outputDimension,
    async embedDocuments(texts: string[]): Promise<number[][]> {
      return embed(texts);
    },
    async embedQuery(text: string): Promise<number[]> {
      const [vector] = await embed([text]);
      return vector!;
    },
    async embed(texts: string[]): Promise<number[][]> {
      return embed(texts);
    },
  };
}

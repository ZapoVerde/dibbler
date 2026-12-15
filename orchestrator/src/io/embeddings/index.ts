/**
 * @file orchestrator/src/io/embeddings/index.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — provider selection, and the lazy seam the optional capability needs
 * @description
 * Mirrors io/llm/index.ts. Fails closed on missing/unrecognized config rather than defaulting — an
 * embedding written with the wrong provider or dimension is much harder to notice later than an
 * error at the call that asked for it.
 *
 * The failure happens at the first embed, not at construction. Embeddings are an optional
 * acceleration of core capabilities (documents, notes, chat recall), not a boot dependency: a
 * household with no provider key must still start, chat, save a document and search it lexically
 * (docs/modularity.md §1 and §8). Construction validates nothing and opens nothing; the adapter is
 * built on the first call, and a failed build is not cached, so a key added in Settings works on the
 * next call rather than requiring a restart.
 *
 * `createEmbeddingProvider`'s env shape is now the migration/seed path only. Runtime provider choice
 * lives in `embedding_spaces` and is built by io/embeddingSpaces/providers.ts, so switching provider
 * is a row activation rather than an env edit and a restart. `createLazyEmbeddingProvider` is kept
 * as the same deferred-build seam for verifications and for any caller that still supplies its own
 * builder.
 *
 * @api-declaration
 * createEmbeddingProvider(env) — reads DIBBLER_EMBEDDINGS_PROVIDER/_MODEL/_API_KEY/_OUTPUT_DIMENSION;
 *   returns a provider that builds (and validates) on the first embed
 * createEmbeddingProviderForSpace(space, apiKey) — the one adapter dispatch used by the space runtime
 * createLazyEmbeddingProvider(options) — builds through a callback on first embed, caches success,
 *   and retries after a failed build
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads process env; delegates to the adapter)
 *     state_ownership: [the one built provider each factory caches]
 *     external_io:     []
 */

import { createOpenAiEmbeddingProvider } from './openai.js';
import { createVoyageEmbeddingProvider } from './voyage.js';
import { EmbeddingsUnavailableError } from './errors.js';
import type { EmbeddingProvider } from './types.js';

export type { EmbeddingProvider } from './types.js';
export type { EmbeddingRuntime, EmbeddedBatch, EmbeddingWriteSession, EmbeddingSubjectKind } from '../embeddingSpaces/types.js';
export { EmbeddingsUnavailableError, isEmbeddingsUnavailable } from './errors.js';
export { embedOrNull, embedBatchesOrNull, type EmbeddingsDegradeResult, type EmbeddingsBatchDegradeResult } from './degrade.js';

/** The provider column's closed vocabulary. Kept here as the one list both the adapter dispatch and
 *  its callers read; the database has the same CHECK so a bad row cannot be written either. */
export const EMBEDDING_PROVIDERS = ['voyage', 'openai'] as const;
export type EmbeddingProviderName = (typeof EMBEDDING_PROVIDERS)[number];

export interface EmbeddingSpaceConfig {
  provider: string;
  model: string;
  dimension: number;
}

function requireDimension(raw: unknown, provider: string): number {
  const dimension = Number(raw);
  if (!Number.isInteger(dimension) || dimension <= 0) {
    throw new EmbeddingsUnavailableError(
      `embedding dimension must be a positive integer, got ${JSON.stringify(raw)} for provider "${provider}"`,
    );
  }
  return dimension;
}

/** Builds and validates one adapter from an embedding space row. The only provider dispatch: a
 *  second caller must not grow its own `if (provider === …)`, or the two can drift. */
export function createEmbeddingProviderForSpace(
  space: EmbeddingSpaceConfig,
  apiKey: string | undefined,
  baseUrl?: string,
): EmbeddingProvider {
  const dimension = requireDimension(space.dimension, space.provider);
  if (!space.model) {
    throw new EmbeddingsUnavailableError(`embedding space for provider "${space.provider}" has no model`);
  }
  if (!apiKey) {
    throw new EmbeddingsUnavailableError(
      `no API key is configured for embedding provider "${space.provider}" — save it in Settings → Credentials`,
    );
  }

  switch (space.provider) {
    case 'voyage':
      return createVoyageEmbeddingProvider({ apiKey, model: space.model, outputDimension: dimension, ...(baseUrl ? { baseUrl } : {}) });
    case 'openai':
      return createOpenAiEmbeddingProvider({ apiKey, model: space.model, outputDimension: dimension, ...(baseUrl ? { baseUrl } : {}) });
    default:
      throw new EmbeddingsUnavailableError(
        `embedding provider "${space.provider}" is not supported (known: ${EMBEDDING_PROVIDERS.join(', ')})`,
      );
  }
}

/** Builds and validates the configured adapter. Throws EmbeddingsUnavailableError, which is the
 *  only failure a caller may treat as "this deployment has no embeddings". */
function buildFromEnv(env: NodeJS.ProcessEnv): EmbeddingProvider {
  const provider = env.DIBBLER_EMBEDDINGS_PROVIDER;
  if (!provider) {
    throw new EmbeddingsUnavailableError(
      'DIBBLER_EMBEDDINGS_PROVIDER is not set — set it to a supported provider (voyage, openai) rather than falling back to a default.',
    );
  }
  if (!(EMBEDDING_PROVIDERS as readonly string[]).includes(provider)) {
    throw new EmbeddingsUnavailableError(
      `DIBBLER_EMBEDDINGS_PROVIDER is set to unrecognized value "${provider}" — set it to a supported provider (voyage, openai).`,
    );
  }
  const model = env.DIBBLER_EMBEDDINGS_MODEL;
  if (!model) {
    throw new EmbeddingsUnavailableError(
      `DIBBLER_EMBEDDINGS_MODEL is required when DIBBLER_EMBEDDINGS_PROVIDER=${provider}`,
    );
  }
  if (!env.DIBBLER_EMBEDDINGS_OUTPUT_DIMENSION) {
    throw new EmbeddingsUnavailableError(
      `DIBBLER_EMBEDDINGS_OUTPUT_DIMENSION is required when DIBBLER_EMBEDDINGS_PROVIDER=${provider}`,
    );
  }
  return createEmbeddingProviderForSpace(
    {
      provider,
      model,
      dimension: requireDimension(env.DIBBLER_EMBEDDINGS_OUTPUT_DIMENSION, provider),
    },
    env.DIBBLER_EMBEDDINGS_API_KEY,
  );
}

export function createEmbeddingProvider(env: NodeJS.ProcessEnv = process.env): EmbeddingProvider {
  const configuredDimension = Number(env.DIBBLER_EMBEDDINGS_OUTPUT_DIMENSION);
  let built: EmbeddingProvider | null = null;

  const build = (): EmbeddingProvider => {
    built ??= buildFromEnv(env);
    return built;
  };

  return {
    // Reported before the first embed so a log line can name what an install is pointed at. Nothing
    // reads either field today, and neither is allowed to throw before the capability is used.
    name: env.DIBBLER_EMBEDDINGS_PROVIDER ?? 'unconfigured',
    dimension: Number.isInteger(configuredDimension) && configuredDimension > 0 ? configuredDimension : 0,
    async embedDocuments(texts: string[]): Promise<number[][]> {
      return build().embedDocuments(texts);
    },
    async embedQuery(text: string): Promise<number[]> {
      return build().embedQuery(text);
    },
    async embed(texts: string[]): Promise<number[][]> {
      return build().embedDocuments(texts);
    },
  };
}

export interface LazyEmbeddingProviderOptions {
  /** Called on the first embed, and again after a failed attempt, so a credential added later takes
   *  effect without a restart. */
  build: () => Promise<EmbeddingProvider>;
  /** Informational only, like createEmbeddingProvider's own fields. */
  name?: string;
  dimension?: number;
}

export function createLazyEmbeddingProvider(options: LazyEmbeddingProviderOptions): EmbeddingProvider {
  let provider: EmbeddingProvider | null = null;
  let inFlight: Promise<EmbeddingProvider> | null = null;

  const resolve = (): Promise<EmbeddingProvider> => {
    if (provider) return Promise.resolve(provider);
    if (!inFlight) {
      inFlight = Promise.resolve()
        .then(() => options.build())
        .then((built) => {
          provider = built;
          return built;
        })
        .catch((err: unknown) => {
          // Not cached: a later call may find a key that was pasted in since.
          inFlight = null;
          throw err;
        });
    }
    return inFlight;
  };

  return {
    name: options.name ?? 'unconfigured',
    dimension: options.dimension ?? 0,
    async embedDocuments(texts: string[]): Promise<number[][]> {
      return (await resolve()).embedDocuments(texts);
    },
    async embedQuery(text: string): Promise<number[]> {
      return (await resolve()).embedQuery(text);
    },
    async embed(texts: string[]): Promise<number[][]> {
      return (await resolve()).embed(texts);
    },
  };
}

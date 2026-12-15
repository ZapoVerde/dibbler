/**
 * @file orchestrator/src/io/embeddingSpaces/providers.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — turns an embedding_spaces row into a live adapter
 * @description
 * The space row names a provider and a model; the key lives in the shared credential store,
 * exactly like every other provider secret (principles.md §12). This is the one place that maps
 * one to the other, so adding a provider is a name here plus an adapter in io/embeddings/, not a
 * second dispatch inside the transfer runner or a plugin.
 *
 * A provider is cached by space id and rebuilt when the row's provider/model/dimension changes. The
 * cache is deliberately not keyed by API key: `resolve` reads the DB on every build, and a failed
 * build is not cached, so a key saved in Settings takes effect on the next embed rather than the
 * next restart (the same rule the lazy env provider has).
 *
 * @api-declaration
 * credentialNameForProvider(provider) — the shared credential a space needs
 * createSpaceProviderFactory(credentials) — providerFor(space), with the per-space cache
 *
 * @contract
 *   assertions:
 *     purity:          impure (credential decrypt, adapter construction)
 *     state_ownership: [the per-space built-provider cache]
 *     external_io:     [provider_credentials reads]
 */

import { createEmbeddingProviderForSpace, EmbeddingsUnavailableError } from '../embeddings/index.js';
import type { EmbeddingProvider } from '../embeddings/types.js';
import type { ProviderCredentialStore } from '../providerCredentials.js';
import type { EmbeddingSpaceRow } from './types.js';

const CREDENTIAL_BY_PROVIDER: Record<string, string> = {
  voyage: 'voyage_api_key',
  openai: 'openai_api_key',
};

export function credentialNameForProvider(provider: string): string | null {
  return CREDENTIAL_BY_PROVIDER[provider] ?? null;
}

export interface SpaceProviderFactory {
  providerFor(space: EmbeddingSpaceRow): Promise<EmbeddingProvider>;
}

export function createSpaceProviderFactory(
  credentials: ProviderCredentialStore,
  env: NodeJS.ProcessEnv = process.env,
): SpaceProviderFactory {
  // The env value is the pre-0127 seed path, kept so an existing deployment whose only key is
  // DIBBLER_EMBEDDINGS_API_KEY does not lose embeddings on upgrade. `resolve` persists it on first
  // use and reads the DB from then on; an env var is never re-read after that row exists.
  const envFallback = (name: string): string | undefined =>
    name === 'voyage_api_key' ? env.DIBBLER_EMBEDDINGS_API_KEY : undefined;
  const cache = new Map<string, { signature: string; provider: EmbeddingProvider }>();

  return {
    async providerFor(space: EmbeddingSpaceRow): Promise<EmbeddingProvider> {
      const signature = `${space.provider}|${space.model}|${space.dimension}`;
      const cached = cache.get(space.space_id);
      if (cached?.signature === signature) return cached.provider;

      const credentialName = credentialNameForProvider(space.provider);
      if (!credentialName) {
        throw new EmbeddingsUnavailableError(
          `embedding space "${space.name}" names unsupported provider "${space.provider}"`,
        );
      }
      const apiKey = await credentials.resolve(credentialName, envFallback(credentialName));
      const provider = createEmbeddingProviderForSpace(space, apiKey ?? undefined);
      cache.set(space.space_id, { signature, provider });
      return provider;
    },
  };
}

/**
 * @file orchestrator/src/server/connections/catalog.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — named-connection model/provider catalogs
 * @description
 * The admin Connections page's read-only catalogs. A connection is resolved through the registry
 * (never by rebuilding a provider from raw config) and its own adapter lists models or upstream
 * providers. No cache lives here: the registry is cheap and the page is not a hot path, so a
 * fetch on open is honest about the provider's current catalog.
 *
 * @api-declaration listModelsForConnection, listModelsForDraft, listProvidersForConnection.
 *
 * @contract
 *   assertions:
 *     purity:          impure (registry lookup + provider catalog IO)
 *     state_ownership: []
 *     external_io:     [LLM provider model catalog endpoints, provider credential store]
 */
import { createLlmProviderForProfile } from '../../io/llm/index.js';
import type { LlmProfile } from '../../io/llm/profiles.js';
import {
  canonicalBaseUrlFor,
  catalogBaseUrlFor,
  isSharedCredentialKind,
  resolveSharedKey,
} from '../../io/llmConnections/providerPolicy.js';
import type { LlmConnectionKind, LlmConnectionStore } from '../../io/llmConnections/types.js';
import type { ProviderCredentialStore } from '../../io/providerCredentials.js';

export interface ConnectionModelsResult {
  models: { id: string; pricing?: { prompt: string; completion: string } }[];
  defaultModel: string;
}

/** The shape a not-yet-saved connection can send to browse its provider's catalog. Shared kinds
 *  authenticate with the shared credential; per-row kinds need the draft's own base URL/key. */
export interface ConnectionCatalogDraft {
  kind: LlmConnectionKind;
  baseUrl?: string;
  apiKey?: string;
}

export interface ConnectionProvidersResult {
  providers: {
    name: string;
    tag: string;
    quantization?: string;
    pricing?: { prompt: string; completion: string };
  }[];
}

export async function listModelsForConnection(
  connections: LlmConnectionStore,
  connectionId: string,
): Promise<ConnectionModelsResult | undefined> {
  const connection = await connections.resolveById(connectionId);
  if (!connection) return undefined;
  const provider = createLlmProviderForProfile(connection);
  const models = provider.listModels ? await provider.listModels() : [{ id: connection.model }];
  return { models, defaultModel: connection.model };
}

/** A draft has no row to resolve, so build the same runtime profile the registry would: shared
 *  kinds borrow the shared key, while a per-row kind can only use what the operator has typed
 *  so far. This is what lets the New-connection form browse before the first Save. */
export async function listModelsForDraft(
  credentials: ProviderCredentialStore,
  draft: ConnectionCatalogDraft,
): Promise<ConnectionModelsResult> {
  if (draft.kind === 'anthropic') {
    throw new Error('Anthropic connections do not expose an OpenAI-style model catalog');
  }

  const profile: LlmProfile = isSharedCredentialKind(draft.kind)
    ? {
        kind: draft.kind === 'openrouter' ? 'openrouter' : 'openai-compatible',
        model: '',
        apiKey: await resolveSharedKey(draft.kind, credentials),
        baseUrl: canonicalBaseUrlFor(draft.kind),
        modelsBaseUrl: catalogBaseUrlFor(draft.kind),
        supportsVision: false,
      }
    : {
        kind: 'openai-compatible',
        model: '',
        apiKey: draft.apiKey ?? '',
        ...(draft.baseUrl?.trim() ? { baseUrl: draft.baseUrl.trim() } : {}),
        supportsVision: false,
      };

  if (!profile.baseUrl) throw new Error('enter a base URL to browse this provider\'s models');
  const provider = createLlmProviderForProfile(profile);
  return { models: provider.listModels ? await provider.listModels() : [], defaultModel: '' };
}

export async function listProvidersForConnection(
  connections: LlmConnectionStore,
  connectionId: string,
  modelId: string,
): Promise<ConnectionProvidersResult | undefined> {
  const connection = await connections.resolveById(connectionId);
  if (!connection) return undefined;
  const provider = createLlmProviderForProfile(connection);
  if (!provider.listProviders) return { providers: [] };
  return { providers: await provider.listProviders(modelId) };
}

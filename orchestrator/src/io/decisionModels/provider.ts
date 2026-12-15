/**
 * @file orchestrator/src/io/decisionModels/provider.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — decision provider construction
 * @description
 * The one place a stored Decision Model becomes a runtime provider. OpenRouter Decisions uses
 * the shared openrouter_api_key; an llm-connection model borrows a named text connection's own
 * transport and credential, so a decision call and a chat call to the same connection cannot drift
 * apart. Construction fails clearly when the selected connection or key is missing rather than
 * substituting another transport.
 *
 * @api-declaration createDecisionModelProvider(profile, deps) -> DecisionModelProvider
 *
 * @contract
 *   assertions:
 *     purity:          impure (resolves credentials/connections, constructs network providers)
 *     state_ownership: []
 *     external_io:     [Postgres via the connection/credential stores, provider APIs via the result]
 */
import { createLlmProviderForProfile } from '../llm/index.js';
import { createGatedLlmProvider } from '../llm/llmGate.js';
import type { OrchestratorSettingsStore } from '../orchestratorSettings.js';
import type { PostgresClient } from '../postgres.js';
import type { LlmConnectionStore } from '../llmConnections/types.js';
import { createLlmDecisionProvider } from './llmDecisionProvider.js';
import { createOpenRouterDecisionsDecisionProvider } from './openRouterDecisions.js';
import type { DecisionModelProfile, DecisionModelProvider } from './types.js';

/** The one method a decision model needs from wherever credentials live: a named lookup. Narrowed
 *  from `ProviderCredentialStore` so a package can pass its `secrets` capability instead of the raw
 *  store — the package has no cipher any more, and handing it the deployment store would defeat the
 *  point of the seam (orchestrator/pluginSecrets.ts). */
export interface CredentialResolver {
  resolve(name: string, envFallback?: string): Promise<string | undefined>;
}

export interface DecisionModelRuntimeDeps {
  credentials: CredentialResolver;
  llmConnections?: LlmConnectionStore;
  db?: PostgresClient;
  settings?: OrchestratorSettingsStore;
}

export async function createDecisionModelProvider(
  profile: DecisionModelProfile,
  deps: DecisionModelRuntimeDeps,
): Promise<DecisionModelProvider> {
  if (profile.provider === 'openrouter-decisions') {
    const apiKey = await deps.credentials.resolve('openrouter_api_key', undefined);
    if (!apiKey) throw new Error('Decision Model requires the shared openrouter_api_key credential');
    return createOpenRouterDecisionsDecisionProvider({ apiKey, model: profile.model });
  }

  if (!profile.connectionId) throw new Error(`Decision Model "${profile.name}" has no connection id`);
  if (!deps.llmConnections) throw new Error('the connection registry is not available to this process');
  const connection = await deps.llmConnections.resolveById(profile.connectionId);
  if (!connection) {
    throw new Error(`Decision Model "${profile.name}" names connection "${profile.connectionId}", which no longer exists`);
  }
  const model = profile.model || connection.model;
  const base = createLlmProviderForProfile({ ...connection, model });
  const llm = deps.db && deps.settings ? createGatedLlmProvider(base, deps.db, deps.settings) : base;
  return createLlmDecisionProvider({ llm, model, providerKind: profile.provider });
}

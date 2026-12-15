/**
 * @file orchestrator/src/io/llmConnections/rowMapping.ts
 * @stamp 2026-11-01
 * @architectural-role Pure Function — DB row to redacted row/runtime profile mapping
 * @description
 * Owns the SELECT column list and the two translations the registry exposes: the redacted admin
 * row (no ciphertext, credential readiness only) and the runtime LlmProfile (credentials resolved
 * server-side). OpenCode Go's routing header and the thinking-disable quirk are applied here, at
 * the one place a stored row becomes a provider config, so every caller gets them.
 *
 * @api-declaration ROW_COLUMNS, toConnectionRow, toConnectionProfile.
 *
 * @contract
 *   assertions:
 *     purity:          toConnectionRow is pure; toConnectionProfile is impure (decrypts/resolves)
 *     state_ownership: []
 *     external_io:     [FieldCipher, ProviderCredentialStore]
 */
import type { FieldCipher } from '../fieldCipher.js';
import type { LlmProfile } from '../llm/profiles.js';
import type { ProviderCredentialStore } from '../providerCredentials.js';
import {
  canonicalBaseUrlFor,
  catalogBaseUrlFor,
  isSharedCredentialKind,
  readProviderCredentialStatus,
  resolveSharedKey,
} from './providerPolicy.js';
import type {
  LlmConnectionDbRow,
  LlmConnectionProfile,
  LlmConnectionRow,
  SharedCredentialKind,
} from './types.js';

export const ROW_COLUMNS = `id, name, kind, model, api_key_ciphertext, base_url, supports_vision,
  provider_order, allow_fallbacks, quantizations, reasoning_history, is_active, created_at, updated_at`;

export function toConnectionRow(
  row: LlmConnectionDbRow,
  readiness: Record<SharedCredentialKind, boolean>,
): LlmConnectionRow {
  const shared = isSharedCredentialKind(row.kind);
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    model: row.model,
    baseUrl: row.base_url,
    supportsVision: row.supports_vision,
    usesProviderCredential: shared,
    providerCredentialConfigured: shared ? readiness[row.kind as SharedCredentialKind] : true,
    providerOrder: row.provider_order,
    allowFallbacks: row.allow_fallbacks,
    quantizations: row.quantizations,
    reasoningHistory: row.reasoning_history,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toProviderRouting(row: LlmConnectionDbRow): LlmProfile['provider'] {
  const order = row.provider_order && row.provider_order.length > 0 ? row.provider_order : undefined;
  const quantizations = row.quantizations && row.quantizations.length > 0 ? row.quantizations : undefined;
  if (!order && !quantizations && row.allow_fallbacks) return undefined;
  return { order, allowFallbacks: row.allow_fallbacks, quantizations };
}

export async function toConnectionProfile(
  row: LlmConnectionDbRow,
  cipher: FieldCipher,
  credentials: ProviderCredentialStore,
  opencodeSessionId?: string,
): Promise<LlmConnectionProfile> {
  const apiKey = isSharedCredentialKind(row.kind)
    ? await resolveSharedKey(row.kind, credentials)
    : cipher.decrypt(row.api_key_ciphertext!);
  const baseUrl = isSharedCredentialKind(row.kind)
    ? canonicalBaseUrlFor(row.kind)
    : row.base_url ?? undefined;
  const headers =
    row.kind === 'opencode-go' && opencodeSessionId
      ? { 'x-opencode-session': opencodeSessionId }
      : undefined;
  return {
    connectionId: row.id,
    connectionName: row.name,
    kind: row.kind === 'anthropic'
      ? 'anthropic'
      : row.kind === 'openrouter'
        ? 'openrouter'
        : 'openai-compatible',
    model: row.model,
    apiKey,
    baseUrl,
    modelsBaseUrl: catalogBaseUrlFor(row.kind),
    supportsVision: row.supports_vision,
    provider: row.kind === 'openrouter' ? toProviderRouting(row) : undefined,
    headers,
    // OpenCode Go's Gemini upstream rejects the `thinking` field outright; every other adapter
    // keeps the default true. This is the same rule index.ts applied to env profiles.
    sendsThinkingDisable: row.kind === 'opencode-go' ? false : undefined,
    // Anthropic has no signed-thinking storage yet, so its adapter ignores this; keeping the
    // stored value on the profile means the setting survives a kind switch uncorrupted.
    reasoningHistory: row.reasoning_history,
  };
}

export async function readReadiness(
  credentials: ProviderCredentialStore,
): Promise<Record<SharedCredentialKind, boolean>> {
  return readProviderCredentialStatus(credentials);
}

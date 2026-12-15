/**
 * @file orchestrator/src/io/llmConnections/providerPolicy.ts
 * @stamp 2026-11-01
 * @architectural-role Pure Function — named connection provider policy
 * @description
 * Owns the decisions every connection surface must agree on: which kinds are shared-credential
 * kinds, each kind's canonical endpoint, how a kind is described to an operator, and how a shared
 * credential is resolved at point of use. No IO except the injected credential store in
 * resolveSharedKey/readProviderCredentialStatus.
 *
 * @api-declaration
 * isSharedCredentialKind, SHARED_CREDENTIAL_BY_KIND, canonicalBaseUrlFor, catalogBaseUrlFor,
 * providerKindDescription, providerCredentialDescription, readProviderCredentialStatus,
 * resolveSharedKey.
 *
 * @contract
 *   assertions:
 *     purity:          mostly pure; the two credential helpers are impure (delegated store IO)
 *     state_ownership: []
 *     external_io:     [ProviderCredentialStore via resolveSharedKey/readProviderCredentialStatus]
 */
import type { CredentialName, ProviderCredentialStore } from '../providerCredentials.js';
import type { LlmConnectionKind, SharedCredentialKind } from './types.js';

const SHARED_KINDS: ReadonlySet<LlmConnectionKind> = new Set(['openrouter', 'deepseek', 'opendesign', 'opencode-go', 'gemini']);

export function isSharedCredentialKind(kind: LlmConnectionKind): kind is SharedCredentialKind {
  return SHARED_KINDS.has(kind);
}

export const SHARED_CREDENTIAL_BY_KIND: Record<SharedCredentialKind, CredentialName> = {
  openrouter: 'openrouter_api_key',
  deepseek: 'deepseek_api_key',
  opendesign: 'opendesign_api_key',
  'opencode-go': 'opencode_go_api_key',
  gemini: 'gemini_api_key',
};

const CANONICAL_BASE_URL: Record<SharedCredentialKind, string> = {
  openrouter: 'https://openrouter.ai/api/v1',
  deepseek: 'https://api.deepseek.com',
  opendesign: 'https://amr-link.open-design.ai/v1',
  'opencode-go': 'https://opencode.ai/inference/go/openai/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
};

export function canonicalBaseUrlFor(kind: SharedCredentialKind): string {
  return CANONICAL_BASE_URL[kind];
}

/** Kinds whose chat endpoint and model-catalog endpoint are not the same base URL. OpenCode Go is
 *  the one case today: chat runs on `inference/go/openai/v1`, which answers 404 to GET /models,
 *  while the gateway publishes its catalog on the Zen base. Keeping both URLs here means every
 *  caller — a saved connection's catalog and a new connection's draft preview — agrees. */
const CATALOG_BASE_URL: Partial<Record<LlmConnectionKind, string>> = {
  'opencode-go': 'https://opencode.ai/zen/go/v1',
};

export function catalogBaseUrlFor(kind: LlmConnectionKind): string | undefined {
  return CATALOG_BASE_URL[kind];
}

export function providerKindDescription(kind: LlmConnectionKind): string {
  if (kind === 'anthropic') return 'Anthropic (per-connection key)';
  if (kind === 'openai-compatible') return 'OpenAI-compatible endpoint (per-connection key)';
  if (kind === 'openrouter') return 'OpenRouter (shared key)';
  if (kind === 'deepseek') return 'DeepSeek (shared key)';
  if (kind === 'opendesign') return 'OpenDesign Cloud (shared key)';
  if (kind === 'gemini') return 'Google Gemini (shared key)';
  return 'OpenCode Go (shared key)';
}

export function providerCredentialDescription(kind: SharedCredentialKind): string {
  return `${providerKindDescription(kind)} credential`;
}

/** Which shared credentials currently have a stored value. The connection registry reports this
 *  read-only so a picker can warn before a turn fails at the provider. */
export async function readProviderCredentialStatus(
  credentials: ProviderCredentialStore,
): Promise<Record<SharedCredentialKind, boolean>> {
  const rows = await credentials.list();
  const configured = new Set(rows.filter((row) => row.configured).map((row) => row.name));
  return {
    openrouter: configured.has(SHARED_CREDENTIAL_BY_KIND.openrouter),
    deepseek: configured.has(SHARED_CREDENTIAL_BY_KIND.deepseek),
    opendesign: configured.has(SHARED_CREDENTIAL_BY_KIND.opendesign),
    'opencode-go': configured.has(SHARED_CREDENTIAL_BY_KIND['opencode-go']),
    gemini: configured.has(SHARED_CREDENTIAL_BY_KIND.gemini),
  };
}

export async function resolveSharedKey(
  kind: SharedCredentialKind,
  credentials: ProviderCredentialStore,
): Promise<string> {
  const name = SHARED_CREDENTIAL_BY_KIND[kind];
  const value = await credentials.resolve(name, undefined);
  if (!value) throw new Error(`${name} is not configured — set the shared key in Settings → Credentials`);
  return value;
}

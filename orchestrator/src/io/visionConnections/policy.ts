/**
 * @file orchestrator/src/io/visionConnections/policy.ts
 * @stamp 2026-11-30
 * @architectural-role Pure Function — vision-reader provider policy
 * @description
 * Owns the two facts every vision surface must agree on: which shared credential authenticates a
 * kind, and where that kind's chat endpoint lives. No IO except the injected credential store in
 * resolveSharedKey/readReadiness.
 *
 * The two OpenCode kinds share `opencode_go_api_key` and differ only by path. That is the whole
 * reason this table exists: Gemini 4 Neon is served by the pay-as-you-go Console endpoint and is not
 * included in Go (live 2026-11-30: the Go endpoint answers 400 "Model gemini-4-neon isn't included
 * in OpenCode Go"), so the reader has to be able to name the other base URL without a second copy of
 * the key. Everything else about the request (auth header, session header, thinking quirk) is the
 * same on both paths.
 *
 * `gemini` here is Google's own OpenAI-compatible endpoint and uses `gemini_api_key`; it is a
 * different kind from the `gemini` text connection only in which table it lives in, which is what
 * lets the grounding family and this one share one Google key.
 *
 * @api-declaration
 * VISION_KINDS, VISION_KIND_LABELS, CREDENTIAL_BY_KIND, BASE_URL_BY_KIND, CATALOG_BASE_URL_BY_KIND,
 * visionKindDescription, visionCredentialFor, visionBaseUrlFor, visionCatalogBaseUrlFor,
 * isVisionConnectionKind, readVisionReadiness, resolveVisionSharedKey.
 *
 * @contract
 *   assertions:
 *     purity:          mostly pure; the three credential helpers are impure (delegated store IO)
 *     state_ownership: []
 *     external_io:     [ProviderCredentialStore via readVisionReadiness/resolveVisionSharedKey]
 */
import type { CredentialName, ProviderCredentialStore } from '../providerCredentials.js';
import type { VisionConnectionKind } from './types.js';

export const VISION_KINDS: readonly VisionConnectionKind[] = ['opencode-go', 'opencode', 'gemini', 'openrouter'];

/** Operator-facing labels. "Pay as you go" is spelled out because the difference between the two
 *  OpenCode rows is billing, not capability, and a picker that only said "OpenCode" twice would be
 *  indistinguishable at the point of choosing. */
export const VISION_KIND_LABELS: Record<VisionConnectionKind, string> = {
  'opencode-go': 'OpenCode Go (subscription)',
  opencode: 'OpenCode Console (pay as you go)',
  gemini: 'Google Gemini (shared key)',
  openrouter: 'OpenRouter (shared key)',
};

/** Which shared shared credential authenticates each kind. Adding a provider is a new entry here
 *  (plus its endpoint), not a new key store. */
export const CREDENTIAL_BY_KIND: Record<VisionConnectionKind, CredentialName> = {
  'opencode-go': 'opencode_go_api_key',
  opencode: 'opencode_go_api_key',
  gemini: 'gemini_api_key',
  openrouter: 'openrouter_api_key',
};

const BASE_URL_BY_KIND: Record<VisionConnectionKind, string> = {
  'opencode-go': 'https://opencode.ai/inference/go/openai/v1',
  // The pay-as-you-go gateway. Same key, same OpenAI-compatible shape, different plan and catalog.
  opencode: 'https://opencode.ai/inference/openai/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  openrouter: 'https://openrouter.ai/api/v1',
};

/** Kinds whose catalog is not served at the chat base URL. Both OpenCode gateways publish the Go
 *  plan's catalog at zen/go; the pay-as-you-go gateway publishes its own at `/inference/v1/models`,
 *  which is one level up from the chat base and is where the Neon entry appears. Keeping the
 *  catalog base separate means the picker can offer Neon for a pay-as-you-go row while the Go row
 *  keeps listing only what the subscription actually serves. */
const CATALOG_BASE_URL_BY_KIND: Partial<Record<VisionConnectionKind, string>> = {
  'opencode-go': 'https://opencode.ai/zen/go/v1',
  opencode: 'https://opencode.ai/inference/v1',
};

export function isVisionConnectionKind(value: unknown): value is VisionConnectionKind {
  return typeof value === 'string' && (VISION_KINDS as readonly string[]).includes(value);
}

export function visionKindDescription(kind: VisionConnectionKind): string {
  return VISION_KIND_LABELS[kind];
}

export function visionCredentialFor(kind: VisionConnectionKind): CredentialName {
  return CREDENTIAL_BY_KIND[kind];
}

export function visionBaseUrlFor(kind: VisionConnectionKind): string {
  return BASE_URL_BY_KIND[kind];
}

export function visionCatalogBaseUrlFor(kind: VisionConnectionKind): string | undefined {
  return CATALOG_BASE_URL_BY_KIND[kind];
}

/** Which shared credentials currently have a stored value, per kind. The Settings table reports
 *  this read-only so an operator can see a missing key before the first read fails. */
export async function readVisionReadiness(
  credentials: ProviderCredentialStore,
): Promise<Record<VisionConnectionKind, boolean>> {
  const rows = await credentials.list();
  const configured = new Set(rows.filter((row) => row.configured).map((row) => row.name));
  return {
    'opencode-go': configured.has(CREDENTIAL_BY_KIND['opencode-go']),
    opencode: configured.has(CREDENTIAL_BY_KIND.opencode),
    gemini: configured.has(CREDENTIAL_BY_KIND.gemini),
    openrouter: configured.has(CREDENTIAL_BY_KIND.openrouter),
  };
}

export async function resolveVisionSharedKey(
  kind: VisionConnectionKind,
  credentials: ProviderCredentialStore,
): Promise<string> {
  const name = CREDENTIAL_BY_KIND[kind];
  const value = await credentials.resolve(name, undefined);
  if (!value) throw new Error(`${name} is not configured — set the shared key in Settings → Credentials`);
  return value;
}

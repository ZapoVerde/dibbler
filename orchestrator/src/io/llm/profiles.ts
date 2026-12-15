/**
 * @file orchestrator/src/io/llm/profiles.ts
 * @stamp 2026-07-23
 * @architectural-role Pure Function — LLM connection profile parsing/validation
 * @description
 * The legacy env-profile shape. Connections are now DB rows (io/llmConnections/), so this module's
 * job is narrow: parse DIBBLER_LLM_PROFILES once on a fresh install so the registry can seed
 * itself, and keep the pure profile/replacement helpers used by that seed. Nothing at runtime
 * resolves a turn through this map any more.
 *
 * @api-declaration
 * LlmProfile, parseLlmProfiles(raw: string) — throws with a specific, actionable message on
 *   any malformed profile rather than silently dropping or guessing at it
 * withOverriddenApiKeys(raw, overrides) — splices a DB-sourced apiKey (io/providerCredentials.ts)
 *   into the otherwise-static profiles JSON before parseLlmProfiles ever sees it, so this module
 *   and createLlmProvider need no other changes to support that
 * withOverriddenModel(raw, profileName, model) — splices a DB-sourced model override
 *   (io/orchestratorSettings.ts's active_llm_model) onto one named profile, same idea
 * withOverriddenSupportsVision(raw, flags) — splices a DB-sourced vision-capability flag
 *   (io/orchestratorSettings.ts's llm_vision_capable_profiles) onto every named profile present in
 *   flags, not just the active one — a chat can pick any configured profile via its own connection
 *   override (server/httpServer.ts's sessionParams.profile), so the flag has to travel with every
 *   profile, the same way withOverriddenApiKeys already does for every profile's own apiKey
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { ReasoningHistory } from './types.js';

export interface LlmProviderRouting {
  /** OpenRouter provider preference order. The first entry is the primary; with
   *  allowFallbacks, the second is retried app-side once if the primary fails or returns blank. */
  order?: string[];
  /** Opt-in app-level retry to the second entry in `order`. Never sent to OpenRouter as
   *  allow_fallbacks — the request always pins one provider so pricing/routing stays predictable. */
  allowFallbacks: boolean;
  /** Optional OpenRouter quantization filter (e.g. ["fp8"]). */
  quantizations?: string[];
}

export interface LlmProfile {
  kind: 'anthropic' | 'openai-compatible' | 'openrouter';
  model: string;
  apiKey: string;
  /** Set when this profile came from the DB-backed connection registry (io/llmConnections/), not
   *  from the legacy env seed. The usage gate logs these on every llm_calls row. */
  connectionId?: string;
  connectionName?: string;
  /** Required when kind is 'openai-compatible' (there's no sane default across vendors);
   *  optional override for 'anthropic' and 'openrouter', which default to their real APIs. */
  baseUrl?: string;
  /** Set only when the provider's GET /models catalog lives on a different base than its chat
   *  endpoint (OpenCode Go: chat on inference/go, catalog on zen/go). Absent means "use baseUrl". */
  modelsBaseUrl?: string;
  /** OpenRouter-only provider pinning/routing. Absent means let OpenRouter route normally. */
  provider?: LlmProviderRouting;
  /** Extra request headers, sent verbatim. Needed by gateways that route on a header rather than
   *  the path — OpenCode Go rejects a request with no `x-opencode-session`, and that header has to
   *  be stable per conversation for its routing and prompt caching to work. Values here are
   *  config, not secrets (secrets stay in apiKey), so they may live in plain profile JSON. */
  headers?: Record<string, string>;
  /** Default true. Set false on a connection that rejects the `thinking` field rather than
   *  ignoring it — see openaiCompatibleWire.ts's OaiRequestDefaults. */
  sendsThinkingDisable?: boolean;
  /** How much stored assistant reasoning this connection replays between turns. Absent means
   *  'tool-call-turns' — the same default llm_connections carries. */
  reasoningHistory?: ReasoningHistory;
  /** Whether this connection's model can accept image attachments. Never set directly in
   *  DIBBLER_LLM_PROFILES — there's no reliable way to auto-detect vision capability across
   *  arbitrary OpenAI-compatible endpoints, so this is always false until
   *  withOverriddenSupportsVision splices in the admin-set, DB-backed flag
   *  (io/orchestratorSettings.ts's llm_vision_capable_profiles) at boot. */
  supportsVision: boolean;
}

const CANONICAL_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

function validateProviderRouting(name: string, kind: LlmProfile['kind'], value: unknown): LlmProviderRouting | undefined {
  if (value === undefined) return undefined;
  if (kind !== 'openrouter') {
    throw new Error(`DIBBLER_LLM_PROFILES["${name}"].provider is only supported when kind is "openrouter"`);
  }
  if (typeof value !== 'object' || value === null) {
    throw new Error(`DIBBLER_LLM_PROFILES["${name}"].provider must be an object`);
  }
  const v = value as Record<string, unknown>;
  const order =
    v.order === undefined
      ? undefined
      : Array.isArray(v.order) && v.order.every((item) => typeof item === 'string' && item.length > 0)
        ? (v.order as string[])
        : undefined;
  if (v.order !== undefined && !order) {
    throw new Error(`DIBBLER_LLM_PROFILES["${name}"].provider.order must be an array of non-empty strings`);
  }
  const quantizations =
    v.quantizations === undefined
      ? undefined
      : Array.isArray(v.quantizations) && v.quantizations.every((item) => typeof item === 'string' && item.length > 0)
        ? (v.quantizations as string[])
        : undefined;
  if (v.quantizations !== undefined && !quantizations) {
    throw new Error(`DIBBLER_LLM_PROFILES["${name}"].provider.quantizations must be an array of non-empty strings`);
  }
  return { order, allowFallbacks: v.allowFallbacks === true, quantizations };
}

function validateReasoningHistory(name: string, value: unknown): ReasoningHistory | undefined {
  if (value === undefined) return undefined;
  if (value === 'enabled' || value === 'tool-call-turns' || value === 'disabled') return value;
  throw new Error(
    `DIBBLER_LLM_PROFILES["${name}"].reasoningHistory must be "enabled", "tool-call-turns", or "disabled"`,
  );
}

function validateHeaders(name: string, value: unknown): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`DIBBLER_LLM_PROFILES["${name}"].headers must be an object of string values`);
  }
  const headers: Record<string, string> = {};
  for (const [header, headerValue] of Object.entries(value as Record<string, unknown>)) {
    if (typeof headerValue !== 'string') {
      throw new Error(`DIBBLER_LLM_PROFILES["${name}"].headers["${header}"] must be a string`);
    }
    headers[header.toLowerCase()] = headerValue;
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

function validateProfile(name: string, value: unknown): LlmProfile {
  if (typeof value !== 'object' || value === null) {
    throw new Error(`DIBBLER_LLM_PROFILES["${name}"] must be an object`);
  }
  const v = value as Record<string, unknown>;

  if (v.kind !== 'anthropic' && v.kind !== 'openai-compatible' && v.kind !== 'openrouter') {
    throw new Error(`DIBBLER_LLM_PROFILES["${name}"].kind must be "anthropic", "openai-compatible", or "openrouter", got ${JSON.stringify(v.kind)}`);
  }
  if (typeof v.model !== 'string' || !v.model) {
    throw new Error(`DIBBLER_LLM_PROFILES["${name}"].model must be a non-empty string`);
  }
  if (typeof v.apiKey !== 'string' || !v.apiKey) {
    throw new Error(`DIBBLER_LLM_PROFILES["${name}"].apiKey must be a non-empty string`);
  }
  if (v.kind === 'openai-compatible' && (typeof v.baseUrl !== 'string' || !v.baseUrl)) {
    throw new Error(`DIBBLER_LLM_PROFILES["${name}"].baseUrl is required when kind is "openai-compatible"`);
  }

  const reasoningHistory = validateReasoningHistory(name, v.reasoningHistory);
  return {
    kind: v.kind,
    model: v.model,
    apiKey: v.apiKey,
    baseUrl:
      v.kind === 'openrouter'
        ? typeof v.baseUrl === 'string' && v.baseUrl
          ? v.baseUrl
          : CANONICAL_OPENROUTER_BASE_URL
        : typeof v.baseUrl === 'string'
          ? v.baseUrl
          : undefined,
    provider: validateProviderRouting(name, v.kind, v.provider),
    headers: validateHeaders(name, v.headers),
    sendsThinkingDisable: v.sendsThinkingDisable !== false,
    ...(reasoningHistory ? { reasoningHistory } : {}),
    supportsVision: v.supportsVision === true,
  };
}

export function parseLlmProfiles(raw: string): Record<string, LlmProfile> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`DIBBLER_LLM_PROFILES is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('DIBBLER_LLM_PROFILES must be a JSON object: {"profileName": {"kind": ..., "model": ..., "apiKey": ...}}');
  }

  const profiles: Record<string, LlmProfile> = {};
  for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
    profiles[name] = validateProfile(name, value);
  }
  return profiles;
}

/**
 * Pure: re-serializes `raw`'s parsed JSON with `apiKey` replaced on whichever named profiles
 * appear in both `raw` and `overrides` (an `undefined` override leaves that profile's existing
 * apiKey untouched, it does not delete the field). kind/baseUrl/model, and any profile not named
 * in overrides, pass through unchanged. Does not itself validate the result — the caller still
 * runs it through parseLlmProfiles/validateProfile same as any other DIBBLER_LLM_PROFILES value.
 */
export function withOverriddenApiKeys(raw: string, overrides: Partial<Record<string, string>>): string {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  for (const [name, apiKey] of Object.entries(overrides)) {
    if (apiKey === undefined) continue;
    const profile = parsed[name];
    if (typeof profile !== 'object' || profile === null) continue;
    parsed[name] = { ...(profile as Record<string, unknown>), apiKey };
  }
  return JSON.stringify(parsed);
}

/**
 * Pure: removes any named profile from the JSON before parsing. Used to drop a connection whose
 * credential isn't configured yet.
 *
 * This exists because fail-closed boot checks can deadlock: a profile that requires a credential
 * will refuse to start the process, and the credential can only be pasted into the Settings UI of
 * that process. Dropping the profile instead makes it simply absent from the connection pickers —
 * an unconfigured optional integration, not an outage — and the key can then be entered.
 *
 * An unknown name is a no-op, so callers can pass every optional profile unconditionally.
 */
export function withoutProfiles(raw: string, names: readonly string[]): string {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  for (const name of names) delete parsed[name];
  return JSON.stringify(parsed);
}

/**
 * Pure: re-serializes `raw`'s parsed JSON with `model` replaced on the one named `profileName`,
 * when `model` is set — the Settings tab's model picker (GET/POST /v1/admin/settings) overriding
 * which model within the active connection is used, the same shape as withOverriddenApiKeys but
 * for a single profile/field instead of many. An unset model, an unknown profileName, or a
 * malformed profile entry all leave `raw` untouched.
 */
export function withOverriddenModel(raw: string, profileName: string, model: string | undefined): string {
  if (!model) return raw;
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const profile = parsed[profileName];
  if (typeof profile !== 'object' || profile === null) return raw;
  parsed[profileName] = { ...(profile as Record<string, unknown>), model };
  return JSON.stringify(parsed);
}

/**
 * Pure: re-serializes `raw`'s parsed JSON with `supportsVision` set to true on every profile name
 * present (and true) in `flags`, false on every other known profile — unlike withOverriddenModel,
 * this applies to every profile in `flags`, not just one, since a chat can select any configured
 * profile via its own connection override (server/httpServer.ts's sessionParams.profile), not just
 * the deployment-wide active one; the vision flag has to travel with whichever profile a turn
 * actually ends up using. A profile name in `flags` that isn't in `raw` is silently ignored (a
 * stale Settings-tab entry for a since-removed profile), same "don't fail the whole boot over a
 * stale reference" shape as withOverriddenApiKeys.
 */
export function withOverriddenSupportsVision(raw: string, flags: Record<string, boolean>): string {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  for (const [name, profile] of Object.entries(parsed)) {
    if (typeof profile !== 'object' || profile === null) continue;
    parsed[name] = { ...(profile as Record<string, unknown>), supportsVision: flags[name] === true };
  }
  return JSON.stringify(parsed);
}

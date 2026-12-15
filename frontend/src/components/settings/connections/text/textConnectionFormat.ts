/**
 * @file frontend/src/components/settings/connections/text/textConnectionFormat.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — draft shape, provider metadata and save/catalog payloads for the text connection editor
 * @description
 * The text-connection form's vocabulary and derivations: the draft shape, which provider kinds need
 * their own key or expose a catalog, the provider display names, and the request bodies sent when
 * browsing a draft catalog or saving. Kept out of the editor so the owner stays about state and IO,
 * and so the payload rules (only OpenRouter may carry providerOrder/quantizations, a blank key is
 * never sent) live in one place.
 *
 * It performs no IO and holds no state; every export is a function of its arguments.
 *
 * @api-declaration
 * Draft, KINDS — the form draft shape and the provider kind list (id, label, display name).
 * needsOwnKey(kind) / hasSharedKey(kind) / isOpenRouter(kind) / hasCatalog(kind) — kind predicates.
 * kindMeta(kind) — the display metadata for a kind, defaulting to the first entry.
 * emptyDraft() / fromConnection(connection) — a fresh draft, or one read back from a saved row.
 * filterModels(catalog, modelFilter) — the catalog's models matching a case-insensitive id filter.
 * matchesSavedConnection(draft, selected, isNew) — whether the form still describes the saved row exactly.
 * draftCatalogRequest(draft) — the catalog request for an unsaved draft.
 * createConnectionPayload(draft) / updateConnectionPayload(draft) — the create/update request bodies.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */
import type {
  ConnectionCatalogInput,
  CreateConnectionInput,
  LlmConnectionKind,
  LlmConnectionSummary,
  ProfileModelsResult,
  ReasoningHistory,
  UpdateConnectionInput,
} from '../../../../api/types';

export interface Draft {
  name: string;
  kind: LlmConnectionKind;
  model: string;
  baseUrl: string;
  apiKey: string;
  supportsVision: boolean;
  providerPrimary: string;
  providerFallback: string;
  allowFallbacks: boolean;
  quantizations: string;
  reasoningHistory: ReasoningHistory;
}

export const KINDS: { id: LlmConnectionKind; label: string; name: string }[] = [
  { id: 'openrouter', label: 'OpenRouter (shared key)', name: 'OpenRouter' },
  { id: 'deepseek', label: 'DeepSeek (shared key)', name: 'DeepSeek' },
  { id: 'opendesign', label: 'OpenDesign (shared key)', name: 'OpenDesign' },
  { id: 'opencode-go', label: 'OpenCode Go (shared key)', name: 'OpenCode Go' },
  { id: 'gemini', label: 'Google Gemini (shared key)', name: 'Gemini' },
  { id: 'anthropic', label: 'Anthropic (own key)', name: 'Anthropic' },
  { id: 'openai-compatible', label: 'OpenAI-compatible (own key)', name: 'OpenAI-compatible' },
];

export const needsOwnKey = (kind: LlmConnectionKind) => kind === 'anthropic' || kind === 'openai-compatible';
export const isOpenRouter = (kind: LlmConnectionKind) => kind === 'openrouter';
export const hasSharedKey = (kind: LlmConnectionKind) => !needsOwnKey(kind);
export const hasCatalog = (kind: LlmConnectionKind) => kind !== 'anthropic';

export function kindMeta(kind: LlmConnectionKind) {
  return KINDS.find((entry) => entry.id === kind) ?? KINDS[0]!;
}

export function emptyDraft(): Draft {
  return {
    name: '',
    kind: 'openrouter',
    model: '',
    baseUrl: '',
    apiKey: '',
    supportsVision: false,
    providerPrimary: '',
    providerFallback: '',
    allowFallbacks: true,
    quantizations: '',
    reasoningHistory: 'tool-call-turns',
  };
}

export function fromConnection(connection: LlmConnectionSummary): Draft {
  return {
    name: connection.name,
    kind: connection.kind,
    model: connection.model,
    baseUrl: connection.baseUrl ?? '',
    apiKey: '',
    supportsVision: connection.supportsVision,
    providerPrimary: connection.providerOrder?.[0] ?? '',
    providerFallback: connection.providerOrder?.[1] ?? '',
    allowFallbacks: connection.allowFallbacks,
    quantizations: (connection.quantizations ?? []).join(', '),
    reasoningHistory: connection.reasoningHistory,
  };
}

export function filterModels(
  catalog: ProfileModelsResult | null,
  modelFilter: string,
): ProfileModelsResult['models'] {
  const needle = modelFilter.trim().toLowerCase();
  return (catalog?.models ?? []).filter(
    (model) => !needle || model.id.toLowerCase().includes(needle),
  );
}

// Use the saved row only while the form still describes it exactly. A changed provider,
// endpoint, or newly typed key must be previewed as a draft, or the list would describe a
// connection the operator is no longer looking at.
export function matchesSavedConnection(
  draft: Draft,
  selected: LlmConnectionSummary | null,
  isNew: boolean,
): boolean {
  return Boolean(
    selected
    && !isNew
    && draft.kind === selected.kind
    && draft.baseUrl.trim() === (selected.baseUrl ?? '').trim()
    && !draft.apiKey,
  );
}

export function draftCatalogRequest(draft: Draft): ConnectionCatalogInput {
  return {
    kind: draft.kind,
    ...(draft.kind === 'openai-compatible' && draft.baseUrl.trim()
      ? { baseUrl: draft.baseUrl.trim() }
      : {}),
    ...(needsOwnKey(draft.kind) && draft.apiKey ? { apiKey: draft.apiKey } : {}),
  };
}

export function createConnectionPayload(draft: Draft): CreateConnectionInput {
  const quantizations = draft.quantizations.split(',').map((part) => part.trim()).filter(Boolean);
  const providerOrder = isOpenRouter(draft.kind)
    ? [draft.providerPrimary, draft.providerFallback].filter(Boolean)
    : [];
  return {
    name: draft.name.trim(),
    kind: draft.kind,
    model: draft.model.trim(),
    ...(needsOwnKey(draft.kind) ? { apiKey: draft.apiKey } : {}),
    ...(draft.baseUrl.trim() ? { baseUrl: draft.baseUrl.trim() } : {}),
    supportsVision: draft.supportsVision,
    ...(providerOrder.length ? { providerOrder } : {}),
    allowFallbacks: draft.allowFallbacks,
    ...(quantizations.length ? { quantizations } : {}),
    reasoningHistory: draft.reasoningHistory,
  };
}

export function updateConnectionPayload(draft: Draft): UpdateConnectionInput {
  const quantizations = draft.quantizations.split(',').map((part) => part.trim()).filter(Boolean);
  const providerOrder = isOpenRouter(draft.kind)
    ? [draft.providerPrimary, draft.providerFallback].filter(Boolean)
    : [];
  return {
    name: draft.name.trim(),
    kind: draft.kind,
    model: draft.model.trim(),
    ...(needsOwnKey(draft.kind) && draft.apiKey ? { apiKey: draft.apiKey } : {}),
    ...(draft.baseUrl.trim() ? { baseUrl: draft.baseUrl.trim() } : {}),
    supportsVision: draft.supportsVision,
    // These two keys may only be *present* for OpenRouter. Sending null on an OpenCode Go /
    // DeepSeek / Anthropic patch is rejected by validatePatch, which made every non-OpenRouter
    // edit fail even though the operator had only changed the model.
    ...(isOpenRouter(draft.kind)
      ? { providerOrder: providerOrder.length ? providerOrder : null }
      : {}),
    allowFallbacks: draft.allowFallbacks,
    ...(isOpenRouter(draft.kind)
      ? { quantizations: quantizations.length ? quantizations : null }
      : {}),
    reasoningHistory: draft.reasoningHistory,
  };
}

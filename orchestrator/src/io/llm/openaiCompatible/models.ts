/**
 * @file orchestrator/src/io/llm/openaiCompatible/models.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the live model and upstream-provider catalogs
 * @description
 * The two read-only HTTP calls behind the dynamic model picker: GET {baseUrl}/models and, where
 * the endpoint exists, OpenRouter's GET {baseUrl}/models/{id}/endpoints. Both are GETs with the
 * bearer key, both go through fetchWithRetry, and both turn a non-ok status into a plain Error
 * naming the route — they never throw ProviderError because they sit outside a chat turn.
 *
 * The response shapes are read defensively because they are display-only: pricing is relayed
 * only when both halves are strings, and an endpoint without a provider_name is dropped rather
 * than surfaced as an unnamed choice. Nothing here computes on the values.
 *
 * @api-declaration
 * listOpenAiCompatibleModels(config) — the live catalog behind server/httpServer.ts's
 *   GET /v1/models, when the active profile is this kind
 * listOpenAiCompatibleModelProviders(config, modelId) — OpenRouter's per-model upstream catalog,
 *   used by an admin to choose provider.order/quantizations
 *
 * @contract
 *   assertions:
 *     purity:          impure (network calls)
 *     state_ownership: []
 *     external_io:     [an OpenAI-compatible models API, OpenRouter's endpoints API]
 */

import { fetchWithRetry } from '../../httpRetry.js';
import type { OpenAiCompatibleConfig } from './types.js';

/** GET {baseUrl}/models — the live catalog behind the "dynamic model picker": whatever a
 *  client's own model dropdown shows (Open WebUI included) comes from this, not a value baked
 *  into config. Standard on OpenAI-compatible APIs; OpenRouter's listing in particular needs no
 *  auth, but the key is sent anyway since some other providers do require it for this route.
 *
 *  `pricing` is OpenRouter's own extension to this otherwise-standard shape (confirmed live:
 *  DeepSeek's /models entries carry only {id, object, owned_by}, no pricing field at all) — read
 *  straight through when present, left undefined otherwise. Not validated beyond "is it an
 *  object with string prompt/completion" since it's display-only, never computed on. */
export async function listOpenAiCompatibleModels(
  config: Pick<OpenAiCompatibleConfig, 'baseUrl' | 'modelsBaseUrl' | 'apiKey'>,
): Promise<{ id: string; pricing?: { prompt: string; completion: string } }[]> {
  const response = await fetchWithRetry(`${config.modelsBaseUrl ?? config.baseUrl}/models`, {
    headers: { authorization: `Bearer ${config.apiKey}` },
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`OpenAI-compatible API error ${response.status} listing models: ${body}`);
  }
  const payload = (await response.json()) as {
    data: { id: string; pricing?: { prompt?: unknown; completion?: unknown } }[];
  };
  return payload.data.map((m) => {
    const pricing =
      typeof m.pricing?.prompt === 'string' && typeof m.pricing?.completion === 'string'
        ? { prompt: m.pricing.prompt, completion: m.pricing.completion }
        : undefined;
    return pricing ? { id: m.id, pricing } : { id: m.id };
  });
}

/** GET {baseUrl}/models/{id}/endpoints — OpenRouter-only: the upstream inference providers
 *  currently serving `modelId`, with their tag, quantization, and published pricing. This is the
 *  catalog an admin uses to choose `provider.order`/`quantizations`; it is not part of the
 *  standard OpenAI-compatible surface, so callers should treat a 404 as "no catalog here". */
export async function listOpenAiCompatibleModelProviders(
  config: Pick<OpenAiCompatibleConfig, 'baseUrl' | 'apiKey'>,
  modelId: string,
): Promise<
  { name: string; tag: string; quantization?: string; pricing?: { prompt: string; completion: string } }[]
> {
  const response = await fetchWithRetry(`${config.baseUrl}/models/${modelId}/endpoints`, {
    headers: { authorization: `Bearer ${config.apiKey}` },
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`OpenAI-compatible API error ${response.status} listing providers for "${modelId}": ${body}`);
  }
  const payload = (await response.json()) as {
    data?: {
      endpoints?: {
        provider_name?: unknown;
        tag?: unknown;
        quantization?: unknown;
        pricing?: { prompt?: unknown; completion?: unknown };
      }[];
    };
  };
  return (payload.data?.endpoints ?? [])
    .filter((endpoint): endpoint is typeof endpoint & { provider_name: string } => typeof endpoint.provider_name === 'string')
    .map((endpoint) => {
      const pricing =
        typeof endpoint.pricing?.prompt === 'string' && typeof endpoint.pricing?.completion === 'string'
          ? { prompt: endpoint.pricing.prompt, completion: endpoint.pricing.completion }
          : undefined;
      const tag = typeof endpoint.tag === 'string' ? endpoint.tag : endpoint.provider_name;
      const quantization = typeof endpoint.quantization === 'string' && endpoint.quantization ? endpoint.quantization : undefined;
      if (quantization) return { name: endpoint.provider_name, tag, quantization, ...(pricing ? { pricing } : {}) };
      return pricing ? { name: endpoint.provider_name, tag, pricing } : { name: endpoint.provider_name, tag };
    });
}

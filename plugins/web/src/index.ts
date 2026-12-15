/**
 * @file plugins/web/src/index.ts
 * @stamp 2026-11-25
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * The contract orchestrator/pluginLoader.ts expects (same as calendar/lists/recipes): an `info`
 * object and an async `registerTools`. No startBackgroundJobs — every tool here is per-call.
 *
 * Three capabilities behind one plugin, each gated on a credential it can actually use:
 *
 * - `web_search` — quick lookups. Up to three providers behind one contract
 *   (`searchProvider.ts`), tried in a fixed order with a per-provider cooldown
 *   (`searchFailover.ts`): Brave when its key exists, then Tavily, then Exa. The order is
 *   cost-then-quality on purpose — Brave is the cheapest per search and enough to pick a URL,
 *   while Tavily and Exa return page content that saves a `read_url` round trip. A household with
 *   one key gets one provider; an install with three gets resilience and content.
 * - `read_url` — reads one page the model or the user picked, through the SSRF guard, and returns
 *   it as Markdown. Needs no credential at all, so it registers whenever the package is enabled.
 * - `deep_research` (the active Grounding connection) — the escalation for open-ended questions,
 *   returning a cited synthesis. Gated on at least one grounding credential existing (Gemini or
 *   Exa), so the model is never offered a capability that cannot run; once registered, it resolves
 *   the active row *per call*, so switching provider, model, or row takes effect immediately with
 *   no restart.
 *
 * `read_url` registering without a key is a deliberate difference from the keyed tools: the rule
 * "never offer a capability that cannot run" is about credentials, and this one has none to be
 * missing. It is gated by the package being enabled, which is the workspace's actual choice.
 *
 * Which provider answers a research call is the active row's `kind`: gemini-grounding resolves
 * gemini_api_key, exa resolves exa_api_key. Both are shared household secrets (docs/principles.md
 * §12); the resolves here only decide whether the tool is worth offering.
 *
 * A research call has a second attempt when the active row fails in a way providerError.ts
 * classifies as capacity/quota/transport (Gemini's 429 is the motivating case). The fallback row is
 * orchestrator_settings' fallback_grounding_connection_id, resolved only on failure, and the
 * result carries the name of the row that actually answered so a fallback is visible rather than
 * silent. A request-shape error is surfaced — the same rule the chat gate follows.
 *
 * @api-declaration
 * info — plugin identity
 * registerTools(deps) — returns read_url, plus web_search and/or deep_research when their
 *   credentials exist
 *
 * @contract
 *   assertions:
 *     purity:          impure (resolves credentials; constructs tools that do network IO)
 *     state_ownership: []
 *     external_io:     [Postgres, via deps.credentials, deps.groundingConnections and deps.settings]
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { log } from '@dibbler/orchestrator/logger';
import { isBreakableProviderError } from '@dibbler/orchestrator/provider-error';
import {
  breakerAllows,
  breakerFailure,
  breakerLastError,
  breakerReset,
  breakerSuccess,
} from '@dibbler/orchestrator/llm-breaker';
import { createBraveSearchProvider } from './braveSearchProvider.js';
import { createDeepResearchTool } from './deepResearchTool.js';
import { createExaGroundingProvider } from './exaGroundingProvider.js';
import { createExaSearchProvider } from './exaSearchProvider.js';
import { createGeminiGroundingProvider } from './geminiGroundingProvider.js';
import { createReadUrlTool } from './readUrlTool.js';
import type { ResearchProvider } from './researchProvider.js';
import { createSearchFailover } from './searchFailover.js';
import { createTavilySearchProvider } from './tavilySearchProvider.js';
import { createWebSearchTool } from './webSearchTool.js';

export const info = {
  id: 'web',
  name: 'Web',
  description:
    'General-purpose web access: search for quick lookups, read one page on demand, and grounded research ' +
    '(the active Grounding connection — Gemini + Google Search or Exa) for open-ended questions that need ' +
    'several sources weighed.',
  capabilitySummary: 'Web search, page reading, and cited web research.',
  config: [
    {
      key: 'brave_api_key',
      kind: 'secret',
      scope: 'household',
      required: false,
      label: 'Brave Search API key',
      help:
        'api.search.brave.com → Subscriptions. The cheapest search provider; tried first. With no search key at all, ' +
        'reading a page and grounded research still work.',
    },
    {
      key: 'tavily_api_key',
      kind: 'secret',
      scope: 'household',
      required: false,
      label: 'Tavily API key',
      help: 'tavily.com → API keys. Returns extracted page text with each result, so a search often needs no page read.',
    },
    {
      key: 'exa_api_key',
      kind: 'secret',
      scope: 'household',
      label: 'Exa API key',
      help: 'exa.ai → API keys. Used for grounded research when the active Grounding connection is Exa, and as a third search provider.',
    },
    {
      key: 'gemini_api_key',
      kind: 'secret',
      scope: 'household',
      label: 'Gemini API key',
      help: 'aistudio.google.com → API keys. Used when the active Grounding connection is Gemini, and by the Gemini text connection.',
    },
  ],
  version: '1.0.0',
  // Opted into the Settings checkbox: an install may not want this at all, or may want the
  // capability without its outside account (docs/modularity.md §1). Default-off.
  checkbox: true,
  surfaces: { tools: true },
  // The PluginInfo contract this package was written against. The loader refuses a package
  // whose declared apiVersion the host does not implement, with a message naming the field.
  apiVersion: '1',
};

export async function registerTools(deps: PluginDeps): Promise<RegisteredTool[]> {
  const tools: RegisteredTool[] = [];

  // read_url needs nothing outside the deployment, so it is offered whenever the package is on.
  tools.push(createReadUrlTool());

  const braveKey = await deps.secrets.resolve('brave_api_key', process.env.DIBBLER_BRAVE_API_KEY);
  const tavilyKey = await deps.secrets.resolve('tavily_api_key', process.env.DIBBLER_TAVILY_API_KEY);
  const exaKey = await deps.secrets.resolve('exa_api_key', process.env.DIBBLER_EXA_API_KEY);
  const geminiKey = await deps.secrets.resolve('gemini_api_key', process.env.DIBBLER_GEMINI_API_KEY);

  const searchProviders = [
    braveKey ? createBraveSearchProvider(braveKey) : undefined,
    tavilyKey ? createTavilySearchProvider(tavilyKey) : undefined,
    exaKey ? createExaSearchProvider(exaKey) : undefined,
  ].filter((p): p is NonNullable<typeof p> => p !== undefined);

  if (searchProviders.length > 0) {
    tools.push(createWebSearchTool(createSearchFailover(searchProviders)));
    log.info(`web: web_search registered with ${searchProviders.map((p) => p.id).join(', ')}`);
  } else {
    log.info('web: no search key configured (brave_api_key, tavily_api_key or exa_api_key) — web_search disabled');
  }

  const grounding = deps.groundingConnections;
  if (grounding && (geminiKey || exaKey)) {
    type Profile = NonNullable<Awaited<ReturnType<typeof grounding.resolveActive>>>;

    const providerFor = (profile: Profile): ResearchProvider => {
      if (!profile.apiKey) {
        const credential = profile.kind === 'exa' ? 'exa_api_key' : 'gemini_api_key';
        throw new Error(
          `Grounding connection "${profile.name}" has no credential configured — set ${credential} in Settings → Credentials.`,
        );
      }
      if (profile.kind === 'gemini-grounding') {
        return createGeminiGroundingProvider(profile.apiKey, profile.model);
      }
      if (profile.kind === 'exa') {
        return createExaGroundingProvider(profile.apiKey, profile.model);
      }
      throw new Error('Unsupported grounding connection kind.');
    };

    tools.push(createDeepResearchTool(async () => {
      const active = await grounding.resolveActive();
      if (!active) {
        throw new Error('No active grounding connection — add or activate one in Settings → Connections → Grounding.');
      }
      return {
        async research(query) {
          let activeError: unknown;
          if (breakerAllows(active.id)) {
            try {
              const result = await providerFor(active).research(query);
              breakerSuccess(active.id);
              return { ...result, provider: active.name };
            } catch (err) {
              if (!isBreakableProviderError(err)) {
                breakerReset(active.id);
                throw err;
              }
              breakerFailure(active.id, err);
              activeError = err;
            }
          }

          const fallbackId = await deps.settings.get('fallback_grounding_connection_id');
          if (!fallbackId || fallbackId === active.id) {
            throw activeError ?? new Error(
              `Grounding provider "${active.name}" is circuit-open (${breakerLastError(active.id) ?? 'recent failure'}) and no fallback is configured.`,
            );
          }
          const fallback = await grounding.resolveById(fallbackId).catch(() => undefined);
          if (!fallback) {
            throw activeError ?? new Error(
              `Grounding provider "${active.name}" is circuit-open and its configured fallback no longer exists.`,
            );
          }
          if (!breakerAllows(fallback.id)) {
            throw new Error(`Both grounding providers are circuit-open ("${active.name}", "${fallback.name}").`);
          }
          try {
            const result = await providerFor(fallback).research(query);
            breakerSuccess(fallback.id);
            return { ...result, provider: fallback.name };
          } catch (err) {
            if (isBreakableProviderError(err)) breakerFailure(fallback.id, err);
            else breakerReset(fallback.id);
            throw err;
          }
        },
      };
    }));
  } else if (!geminiKey && !exaKey) {
    log.info('web: no gemini_api_key or exa_api_key configured (Settings tab or env), deep_research disabled');
  } else {
    log.info('web: no grounding connection store wired, deep_research disabled');
  }

  return tools;
}

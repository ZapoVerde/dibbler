/**
 * @file orchestrator/src/io/vision/visionModels.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — live vision model catalog, cached
 * @description
 * Fetches each named connection's real model catalog so the Vision page can offer actual models,
 * not just each connection's configured default. It is deliberately NOT filtered by image-input
 * modality: capability is not tracked here — a connection that can't read the image surfaces its
 * own error, which is more honest than a filter that silently hides an option. Any error is
 * reported per connection and the picker falls back to that connection's configured model, so one
 * unreachable catalog never blanks the page.
 *
 * Cached briefly because the page fetches this on every visit and a catalog changes on the order
 * of days; a stale entry costs a confusing 400 at read time, not a wrong reading.
 *
 * @api-declaration createVisionCatalog(deps) — { list(connections) => VisionConnectionCatalog[] }
 *
 * @contract
 *   assertions:
 *     purity:          impure (calls each connection's /models via the injected lister)
 *     state_ownership: [per-connection catalog cache]
 *     external_io:     [HTTP via listModels]
 */

export interface CatalogModel {
  id: string;
  pricing?: { prompt: string; completion: string };
}

export interface VisionConnectionCatalog {
  connectionId: string;
  connectionName: string;
  /** The connection's configured model — shown as the default and always selectable, even if the
   *  live catalog couldn't be reached. */
  defaultModel: string;
  models: CatalogModel[];
  /** Set when the catalog fetch failed. The picker still offers `defaultModel`. */
  error?: string;
}

export interface VisionCatalogDeps {
  listModels: (connectionId: string) => Promise<CatalogModel[]>;
  /** Injected so tests can control expiry without sleeping. */
  now?: () => number;
  ttlMs?: number;
}

interface CacheEntry {
  at: number;
  value: VisionConnectionCatalog;
}

const DEFAULT_TTL_MS = 10 * 60 * 1000;

export function createVisionCatalog(deps: VisionCatalogDeps) {
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? DEFAULT_TTL_MS;
  const cache = new Map<string, CacheEntry>();

  async function one(connectionId: string, connectionName: string, defaultModel: string): Promise<VisionConnectionCatalog> {
    const cached = cache.get(connectionId);
    if (cached && now() - cached.at < ttlMs) return cached.value;

    let value: VisionConnectionCatalog;
    try {
      const listed = await deps.listModels(connectionId);
      // The configured model is always offered. A provider's catalog can omit it (preview or
      // pinned builds), and a picker that silently drops the value that is currently saved would
      // show a blank select for a working configuration.
      const seen = new Set(listed.map((m) => m.id));
      const models = seen.has(defaultModel) ? listed : [{ id: defaultModel }, ...listed];
      value = { connectionId, connectionName, defaultModel, models };
    } catch (err) {
      value = {
        connectionId,
        connectionName,
        defaultModel,
        models: [{ id: defaultModel }],
        error: err instanceof Error ? err.message : String(err),
      };
    }
    cache.set(connectionId, { at: now(), value });
    return value;
  }

  return {
    /** Every requested connection, in the order given, with independent failures. */
    list(connections: { connectionId: string; connectionName: string; defaultModel: string }[]): Promise<VisionConnectionCatalog[]> {
      return Promise.all(connections.map((c) => one(c.connectionId, c.connectionName, c.defaultModel)));
    },
  };
}

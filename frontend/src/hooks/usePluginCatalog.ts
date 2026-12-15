/**
 * @file frontend/src/hooks/usePluginCatalog.ts
 * @stamp 2026-11-11
 * @architectural-role Stateful Owner — the enabled add-ons that contribute a view
 * @description
 * One fetch of `GET /v1/plugins` on load, shared by the app menu and the landing deck. Both must
 * agree about which add-ons exist, and fetching twice would let them disagree for the length of a
 * request.
 *
 * Three behaviours worth stating, because each is a choice:
 *
 *   - **A failed fetch degrades to core only.** The menu then shows platform destinations and no
 *     add-on section. That is the pre-existing behaviour and is better than a menu that refuses to
 *     open because one auxiliary call failed.
 *   - **It re-fetches when the window regains focus, and when the Plugins panel announces an
 *     applied generation.** Enablement is deployment-wide and applies without a restart; without
 *     this, the admin who just saved would keep a stale menu until a full reload, and another
 *     member's tab would not notice until it was focused.
 *   - **It never blocks first paint.** The hook starts empty and fills in; every consumer must
 *     therefore treat "no plugins yet" as "core only" rather than as "loading".
 *
 * @api-declaration
 *   usePluginCatalog(apiKey) — { plugins, loading, error }
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP, browser focus listener)
 *     state_ownership: [the fetched plugin list and its load state]
 *     external_io:     [GET /v1/plugins]
 */
import { useCallback, useEffect, useState } from 'react';
import type { PluginMenuItem } from '../lib/viewRegistry';
import { getPluginCatalog } from '../api/client';

export interface PluginCatalogState {
  plugins: PluginMenuItem[];
  loading: boolean;
  error: string | null;
}

export function usePluginCatalog(apiKey: string | null): PluginCatalogState {
  const [plugins, setPlugins] = useState<PluginMenuItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (isCancelled: () => boolean) => {
      getPluginCatalog(apiKey)
        .then((result) => {
          if (isCancelled()) return;
          setPlugins(result.plugins);
          setError(null);
        })
        .catch((err: unknown) => {
          if (isCancelled()) return;
          // Degrade to core only rather than failing: a menu with no add-on section is the
          // pre-existing behaviour, and better than a menu that will not open.
          setPlugins([]);
          setError(err instanceof Error ? err.message : 'failed to load plugins');
        })
        .finally(() => {
          if (!isCancelled()) setLoading(false);
        });
    },
    [apiKey],
  );

  useEffect(() => {
    let cancelled = false;
    load(() => cancelled);

    // Focus is the cheapest moment to notice another tab's change; the event covers the save this
    // tab just made, where focus never moved.
    const reload = () => load(() => cancelled);
    window.addEventListener('focus', reload);
    window.addEventListener('dibbler:plugin-catalog-changed', reload);

    return () => {
      cancelled = true;
      window.removeEventListener('focus', reload);
      window.removeEventListener('dibbler:plugin-catalog-changed', reload);
    };
  }, [load]);

  return { plugins, loading, error };
}

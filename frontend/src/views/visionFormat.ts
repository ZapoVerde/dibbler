/**
 * @file frontend/src/views/visionFormat.ts
 * @stamp 2026-11-09
 * @architectural-role Pure Function — labels and display formatters for the vision feed
 * @description
 * The label maps and string/number formatters VisionView and its presentational children render
 * with. Nothing here fetches, stores, or reads a file: every export is input in, display string
 * out, so the view can share one definition of "how a receipt amount looks" without any of these
 * helpers dragging state or IO along.
 *
 * @api-declaration
 * TYPE_LABEL / STATUS_LABEL — the words shown for an image type and a balance status.
 * MIME_BY_EXT — the accepted upload extensions mapped to MIME types.
 * errorMessage(err, fallback) — the message of an Error, else the caller's fallback.
 * optionsByConnection(...) — one select option group per connection, qualified and filtered.
 * money(amount, currency) / cents(amount) / formatWhen(iso) — display strings, '—' when absent.
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type {
  VisionConfig,
  VisionImageType,
  VisionBalanceStatus,
  VisionProfileCatalog,
} from '../api/types';

export const TYPE_LABEL: Record<VisionImageType, string> = {
  receipt: 'Receipt',
  document: 'Document',
  scene: 'Scene',
};

export const STATUS_LABEL: Record<VisionBalanceStatus, string> = {
  ok: 'Balanced',
  flagged: 'Flagged',
  unverified: 'Unverified',
};

export const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

/** One <optgroup> per connection, each listing that connection's real models. When the live catalog
 *  couldn't be fetched at all, falls back to the configured model per connection — a blank dropdown
 *  would read as "unconfigured" for a setup that works. `selectedId` is force-included when absent
 *  from the catalog, since a <select> whose value isn't among its options renders blank. */
export function optionsByConnection(
  catalogs: VisionProfileCatalog[],
  config: VisionConfig | null,
  selectedId: string,
  excludeId?: string,
  filter?: string,
): { connectionId: string; connectionName: string; ids: string[]; error?: string; empty: boolean }[] {
  const source: VisionProfileCatalog[] =
    catalogs.length > 0
      ? catalogs
      : (config?.models ?? []).map((m) => ({
          connectionId: m.connectionId,
          connectionName: m.connectionName,
          defaultModel: m.model,
          models: [{ id: m.model }],
        }));

  const needle = filter?.trim().toLowerCase() ?? '';
  return source.map((connection) => {
    const all = connection.models
      .map((m) => m.id)
      .filter((id) => !needle || id.toLowerCase().includes(needle))
      // Catalogs report BARE model ids ("google/gemini-4-argon"), but every id that leaves here must
      // be qualified ("<connection-id>:google/gemini-4-argon") — that is the form saveVisionConfig
      // and the vision resolver both parse.
      .map((id) => `${connection.connectionId}:${id}`)
      .filter((id) => id !== excludeId);
    // Keep the saved value selectable even if this connection's catalog doesn't list it, or the
    // filter excludes it — otherwise the select renders blank for a value that is genuinely saved.
    const saved = selectedId.startsWith(`${connection.connectionId}:`) ? selectedId : null;
    const withSaved = saved && !all.includes(saved) && saved !== excludeId ? [saved, ...all] : all;
    // Hide a group the filter emptied *unless* it holds the current selection — an empty optgroup
    // would still render as a confusing label.
    return { connectionId: connection.connectionId, connectionName: connection.connectionName, ids: withSaved, error: connection.error, empty: withSaved.length === 0 };
  });
}

export function money(amount: number | null, currency = 'AUD'): string {
  if (amount === null) return '—';
  const symbol = currency === 'AUD' ? '$' : `${currency} `;
  return `${symbol}${amount.toFixed(2)}`;
}

export function cents(amount: number | null): string {
  if (amount === null) return '—';
  // Sub-cent amounts are normal here (a receipt read costs ~$0.02), so fixed dollars would round
  // every row to $0.00 and make the cost column useless.
  return `$${amount.toFixed(4)}`;
}

export function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

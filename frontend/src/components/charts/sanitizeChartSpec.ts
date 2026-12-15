/**
 * @file frontend/src/components/charts/sanitizeChartSpec.ts
 * @stamp 2026-11-04
 * @architectural-role Pure Function — parses and bounds a model-authored Vega-Lite spec before
 *   React ever hands it to vega-embed
 * @description
 * A chart arrives as text: a fenced `chart` block whose body is JSON. That is the whole reason
 * charts can live in a chat message, a document, or a saved report without a new storage shape —
 * but it also means the model controls a structure with its own loader, expression language, and
 * mark types. This module is the one gate between that text and the renderer.
 *
 * The rules are deliberately narrower than Vega-Lite:
 *   - inline data only (`data.values`, or Altair's top-level `datasets`); a `data` source may not
 *     name `url`, `sequence`, `graticule`, or `sphere`, because those fetch or generate data from
 *     outside the message. A *row* with a `url` column is still ordinary data.
 *   - no `href` keys and no image marks — a chart is a picture, not a link or a remote image.
 *   - a bounded spec size and row count, so a hostile or merely careless model cannot pin the
 *     tab compiling a million-point scatter.
 *
 * This is not a full Vega sandbox. The real boundary is that no remote loader is reachable and
 * the spec is a JSON document, not HTML or JavaScript. The caps keep the failure mode cheap.
 *
 * @api-declaration
 * parseChartSpec(text) — JSON.parse + sanitize; the shape the fenced renderer calls.
 * sanitizeChartSpec(value) — sanitize an already-parsed spec (the Python tool's chart field).
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

const MAX_SPEC_BYTES = 120_000;
const MAX_VALUES_ROWS = 1_000;

const CHART_KEYS = ['mark', 'layer', 'facet', 'hconcat', 'vconcat', 'concat', 'repeat', 'spec'] as const;

export type ChartSpecResult =
  | { ok: true; spec: Record<string, unknown> }
  | { ok: false; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function walkForUnsafeContent(node: unknown, path: string): string | undefined {
  if (Array.isArray(node)) {
    if (path.endsWith('.values') && node.length > MAX_VALUES_ROWS) {
      return `${path} has ${node.length} rows; the limit is ${MAX_VALUES_ROWS}`;
    }
    for (let i = 0; i < node.length; i++) {
      const problem = walkForUnsafeContent(node[i], `${path}[${i}]`);
      if (problem) return problem;
    }
    return undefined;
  }

  if (!isRecord(node)) return undefined;

  for (const [key, value] of Object.entries(node)) {
    // Inline data is data, not chart structure. A column literally named `url` (a repo link, a
    // source field) is ordinary tabular content and must not be mistaken for a remote dataset.
    // Row count is still bounded above, before this recursion.
    if (key === 'values' || key === 'datasets') {
      if (Array.isArray(value) && value.length > MAX_VALUES_ROWS) {
        return `${path}.${key} has ${value.length} rows; the limit is ${MAX_VALUES_ROWS}`;
      }
      if (isRecord(value)) {
        for (const [name, rows] of Object.entries(value)) {
          if (Array.isArray(rows) && rows.length > MAX_VALUES_ROWS) {
            return `${path}.${key}.${name} has ${rows.length} rows; the limit is ${MAX_VALUES_ROWS}`;
          }
        }
      }
      continue;
    }
    if (key === 'data' && typeof value === 'string') {
      return `${path}.data is a string URL; charts must use inline data values`;
    }
    if (key === 'data' && isRecord(value)) {
      // A data source is either inline rows, a named dataset, or nothing. `sequence`,
      // `graticule`, `sphere`, and `url` can generate or fetch unbounded data, so they are not
      // part of the accepted vocabulary.
      const allowed = new Set(['values', 'datasets', 'name', 'format']);
      const unknown = Object.keys(value).find((dataKey) => !allowed.has(dataKey));
      if (unknown) {
        return `${path}.data.${unknown} is not allowed — charts must use inline data values`;
      }
    }
    if (key === 'url') return `${path}.url is not allowed — charts must use inline data`;
    if (key === 'href') return `${path}.href is not allowed — charts must not contain links`;
    if (key === 'mark' && (value === 'image' || (isRecord(value) && value.type === 'image'))) {
      return `${path}.mark.type "image" is not allowed — charts must not load remote images`;
    }
    const problem = walkForUnsafeContent(value, `${path}.${key}`);
    if (problem) return problem;
  }
  return undefined;
}

export function sanitizeChartSpec(value: unknown): ChartSpecResult {
  if (!isRecord(value)) {
    return { ok: false, reason: 'chart spec must be a JSON object' };
  }
  if (!CHART_KEYS.some((key) => key in value)) {
    return { ok: false, reason: `chart spec has none of: ${CHART_KEYS.join(', ')}` };
  }
  const problem = walkForUnsafeContent(value, 'spec');
  if (problem) return { ok: false, reason: problem };

  const serialized = JSON.stringify(value);
  if (serialized.length > MAX_SPEC_BYTES) {
    return { ok: false, reason: `chart spec is ${serialized.length} bytes; the limit is ${MAX_SPEC_BYTES}` };
  }
  return { ok: true, spec: value };
}

export function parseChartSpec(text: string): ChartSpecResult {
  if (text.length > MAX_SPEC_BYTES) {
    return { ok: false, reason: `chart spec is ${text.length} bytes; the limit is ${MAX_SPEC_BYTES}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'chart spec is not valid JSON' };
  }
  return sanitizeChartSpec(parsed);
}

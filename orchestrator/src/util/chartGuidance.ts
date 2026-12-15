/**
 * @file orchestrator/src/util/chartGuidance.ts
 * @stamp 2026-11-04
 * @architectural-role Pure Function — the quiet system-level note that tells the model charts
 *   exist and how to emit one
 * @description
 * A tool description reaches the model only when the tool is offered and only in the tool
 * manifest. A chart is not a tool call: it is an assistant message containing a `chart` fence.
 * Without a line somewhere in the context, the model has no reason to know that is supported, so
 * it will describe a trend in prose forever. This is that line.
 *
 * Kept as one short note appended to the system prompt, not a tool, because principles.md §2
 * says the LLM decides when a chart helps; a `render_chart` tool would make a presentation choice
 * look like a data operation and burn a tool round. The renderer (ChartBlock.tsx) is the only
 * judge of whether the spec is valid; this note is only the invitation and the shape.
 *
 * The guidance is deliberately about **presentation**, not analysis: aggregate first, chart only
 * when it beats a sentence, inline values only, no remote data. The sanitizer enforces the hard
 * parts regardless of what the model does here.
 *
 * @api-declaration
 * CHART_GUIDANCE — the note, appended once to the first system message by loop.ts.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export const CHART_GUIDANCE = `Charts: when a trend, distribution, or comparison is clearer as a picture than as prose, emit a fenced code block tagged \`chart\` whose body is one JSON object — a Vega-Lite spec with inline data values. Example:

\`\`\`chart
{"data":{"values":[{"month":"Jul","spend":420},{"month":"Aug","spend":512}]},"mark":{"type":"bar","tooltip":true},"encoding":{"x":{"field":"month","type":"ordinal","title":"Month"},"y":{"field":"spend","type":"quantitative","title":"Spend ($)"}}}
\`\`\`

Use \`data.values\` only — never \`data.url\`, never remote images, never links. Aggregate in SQL first; the chart carries a summary (a few dozen points), not a raw table. Prefer bar, line, area, point, rect/heatmap, boxplot, or a layered/faceted combination. Omit width so the chart fills its container; set axis titles and units. A short sentence before the chart is enough — do not also reproduce the same numbers as a table unless the exact values matter. When a chart would not add anything, answer in prose.`;

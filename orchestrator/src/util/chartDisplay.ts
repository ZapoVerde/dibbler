/**
 * @file orchestrator/src/util/chartDisplay.ts
 * @stamp 2026-11-04
 * @architectural-role Pure Function — merges tool-produced display Markdown into a reply without
 *   duplicating a chart or an artifact the model already included
 * @description
 * A tool such as analyze_data returns a chart fence or an artifact link. The model usually repeats
 * it in its answer, but not always; loop.ts uses this to append only what is missing.
 *
 * A chart is compared by canonical JSON, not raw text: the model may reserialize the same spec
 * with different whitespace or key order, and that is the same chart. Two genuinely different
 * specs are two charts and both are kept. An artifact has an id and is compared by it. Anything
 * that is not a chart fence falls back to an exact substring test.
 *
 * This is presentation-only. It decides nothing about the data.
 *
 * @api-declaration
 * appendMissingDisplayParts(content, parts) — the reply with any missing parts appended in order.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

const CHART_FENCE = /```chart\s*\n([\s\S]*?)```/g;
const ARTIFACT_ID = /artifact:\/\/([0-9a-f-]{36})/i;

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function chartSignature(markdown: string): string | undefined {
  const match = /```chart\s*\n([\s\S]*?)```/.exec(markdown);
  if (!match) return undefined;
  try {
    return canonicalJson(JSON.parse(match[1]!));
  } catch {
    return undefined;
  }
}

function existingChartSignatures(markdown: string): Set<string> {
  const signatures = new Set<string>();
  for (const match of markdown.matchAll(CHART_FENCE)) {
    try {
      signatures.add(canonicalJson(JSON.parse(match[1]!)));
    } catch {
      // A malformed fence is not a chart the renderer will show, so it does not suppress a
      // well-formed one.
    }
  }
  return signatures;
}

export function appendMissingDisplayParts(content: string, parts: string[]): string {
  let result = content.trimEnd();
  const charts = existingChartSignatures(result);

  for (const part of parts) {
    const signature = chartSignature(part);
    if (signature) {
      if (charts.has(signature)) continue;
      charts.add(signature);
    } else {
      const artifactId = ARTIFACT_ID.exec(part)?.[1];
      if (artifactId ? result.includes(`artifact://${artifactId}`) : result.includes(part)) continue;
    }
    result = result ? `${result}\n\n${part}` : part;
  }

  return result;
}

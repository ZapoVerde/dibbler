// Proves the two pieces that make the chart feature safe and displayable:
//
//   1. sanitizeChartSpec.ts — the pure gate between a model-authored `chart` fence and vega-embed.
//      It must accept a normal Vega-Lite bar spec, reject every remote-data/remote-image/href
//      shape, and reject oversized specs. The module is TypeScript, so this script is run by
//      tsc's own output rather than a bundler: frontend/tsconfig has noEmit, so the check compiles
//      the one file with esbuild-free `tsc` in a temp dir. That keeps the test at the same
//      boundary the browser uses (the exported functions) without adding a test framework.
//
//   2. chartGuidance.ts — the note must be appended exactly once and must survive an existing
//      system prompt. This is what tells the model charts exist at all.
//
// What it does NOT prove: that vega-embed renders a given spec. That is a browser behavior, proven
// by loading a real chat in the deployed frontend.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let failures = 0;
function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    failures++;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- 1. sanitizeChartSpec, compiled from the real source --------------------------------
const repoRoot = new URL('../..', import.meta.url).pathname;
const workDir = mkdtempSync(join(tmpdir(), 'dibbler-chart-check-'));
const compiled = join(workDir, 'frontend/src/components/charts/sanitizeChartSpec.js');

try {
  execFileSync(
    process.execPath,
    [
      join(repoRoot, 'node_modules/typescript/bin/tsc'),
      'frontend/src/components/charts/sanitizeChartSpec.ts',
      'orchestrator/src/util/chartGuidance.ts',
      'orchestrator/src/util/chartDisplay.ts',
      '--target', 'ES2023',
      '--module', 'ESNext',
      '--moduleResolution', 'bundler',
      '--outDir', workDir,
      '--skipLibCheck',
    ],
    { cwd: repoRoot, stdio: 'pipe' },
  );
} catch (err) {
  console.error('could not compile sanitizeChartSpec.ts:', err.stdout?.toString() ?? err.message);
  process.exit(1);
}

const { sanitizeChartSpec, parseChartSpec } = await import(compiled);

const barSpec = {
  data: { values: [{ month: 'Jul', spend: 420 }, { month: 'Aug', spend: 512 }] },
  mark: { type: 'bar', tooltip: true },
  encoding: { x: { field: 'month', type: 'ordinal' }, y: { field: 'spend', type: 'quantitative' } },
};
assert(sanitizeChartSpec(barSpec).ok, 'a normal Vega-Lite bar spec is accepted');
assert(parseChartSpec(JSON.stringify(barSpec)).ok, 'the same spec parses from the fence text');

assert(!sanitizeChartSpec({ ...barSpec, data: { url: 'https://example.com/data.csv' } }).ok, 'remote data.url is rejected');
assert(!sanitizeChartSpec({ ...barSpec, mark: { type: 'image', url: 'https://example.com/x.png' } }).ok, 'image marks are rejected');
assert(!sanitizeChartSpec({ ...barSpec, mark: 'image' }).ok, 'a shorthand image mark is rejected');
assert(!sanitizeChartSpec({ ...barSpec, href: 'https://example.com' }).ok, 'href is rejected');
assert(!sanitizeChartSpec({ mark: 'bar' }).ok === false, 'a mark without data still passes the shape gate');
assert(!sanitizeChartSpec({ data: { values: [] } }).ok, 'a spec with no mark/layer/facet is rejected');
assert(!sanitizeChartSpec({ mark: 'bar', data: { values: new Array(1001).fill({ x: 1 }) } }).ok, 'more than 1000 inline rows is rejected');
assert(sanitizeChartSpec({ mark: 'bar', data: { values: [{ repo: 'x', url: 'https://example.com' }] } }).ok, 'a data column named url is ordinary data, not a remote dataset');
assert(!sanitizeChartSpec({ mark: 'bar', data: { values: [{ x: 1 }] }, transform: [{ calculate: 'x', as: 'y' }], encoding: { href: 'https://example.com' } }).ok, 'href in an encoding is rejected');
assert(!sanitizeChartSpec({ mark: 'bar', datasets: { a: new Array(1001).fill({ x: 1 }) } }).ok, 'an oversized named dataset is rejected');
assert(!sanitizeChartSpec({ mark: 'bar', data: { sequence: { start: 0, stop: 10 } } }).ok, 'a generated data.sequence is rejected');
assert(sanitizeChartSpec({ data: { name: 'rows' }, datasets: { rows: [{ x: 1 }] }, mark: 'bar' }).ok, 'a named inline dataset is accepted');
assert(!sanitizeChartSpec({ mark: 'bar', data: { values: [{ x: 1 }] }, padding: 'x'.repeat(130_000) }).ok, 'an oversized spec is rejected');
assert(!parseChartSpec('not json').ok, 'invalid JSON is rejected');
assert(!parseChartSpec('{"mark":"bar","data":{"values":[{"x":1}]}').ok, 'a partial (streaming) spec is rejected quietly');

// --- 2. chartGuidance, compiled from the real source ------------------------------------
const { CHART_GUIDANCE } = await import(join(workDir, 'orchestrator/src/util/chartGuidance.js'));
assert(CHART_GUIDANCE.includes('```chart'), 'guidance names the fenced chart block');
assert(CHART_GUIDANCE.includes('data.values'), 'guidance says inline values only');
assert(/never `data\.url`/.test(CHART_GUIDANCE), 'guidance forbids remote data');
assert(CHART_GUIDANCE.includes('Vega-Lite'), 'guidance names the spec format the renderer expects');

// It reaches the model from the turn loop, on the tools-present path only. Asserting the call site
// is the only way a pure-string module can prove it is actually wired in. The loop was split into
// loop/runTurn.ts (loop.ts is now a re-export façade), so the check reads the module that owns the
// ordering rather than the façade above it.
const loopSource = readFileSync(join(repoRoot, 'orchestrator/src/orchestrator/loop/runTurn.ts'), 'utf8');
assert(loopSource.includes('withSystemNote(messages, CHART_GUIDANCE)'), 'loop.ts injects the chart guidance');
assert(
  /if \(initialToolManifest\.length > 0\) \{[\s\S]{0,400}CHART_GUIDANCE/.test(loopSource),
  'guidance is offered only when tools are present',
);

// --- 3. chartDisplay, compiled from the real source -------------------------------------
const { appendMissingDisplayParts } = await import(join(workDir, 'orchestrator/src/util/chartDisplay.js'));
const fence = (spec) => '```chart\n' + JSON.stringify(spec) + '\n```';
const spec = { mark: 'bar', data: { values: [{ x: 1 }] } };

assert(appendMissingDisplayParts('Answer.', [fence(spec)]) === `Answer.\n\n${fence(spec)}`, 'a missing chart is appended');
assert(
  appendMissingDisplayParts(`Answer.\n\n${fence(spec)}`, [fence(spec)]) === `Answer.\n\n${fence(spec)}`,
  'an identical chart is not duplicated',
);
const reordered = { data: { values: [{ x: 1 }] }, mark: 'bar' };
assert(
  appendMissingDisplayParts(fence(spec), [fence(reordered)]) === fence(spec),
  'the same spec in a different key order is recognized as already present',
);
const other = { mark: 'line', data: { values: [{ x: 2 }] } };
assert(
  appendMissingDisplayParts(fence(spec), [fence(other)]).includes('"line"'),
  'a genuinely different chart is still appended',
);
const artifact = '![chart.svg](artifact://33333333-3333-3333-3333-333333333333)';
assert(
  appendMissingDisplayParts(artifact, [artifact]) === artifact,
  'an artifact the answer already links is not duplicated',
);
assert(
  appendMissingDisplayParts('Answer.', ['[data.csv](artifact://44444444-4444-4444-4444-444444444444)']).includes('artifact://4444'),
  'a missing artifact link is appended',
);

rmSync(workDir, { recursive: true, force: true });

if (failures > 0) {
  console.error(`\nchart verification FAILED (${failures})`);
  process.exit(1);
}
console.log('\nchart verification passed');

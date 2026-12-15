// Proves the downgrade gate: a build older than the data in this database refuses to load, and
// says so with both versions and both ways out.
//
// This is the check that makes "keep the data across uninstall" safe. Without it, rolling an image
// back means old code reading columns written by newer code — mis-parsed JSON, wrong assumptions,
// silently corrupted rows, no error anywhere. A refusal is loud; that corruption is not.
//
// Run: node orchestrator/scripts/verify-plugin-version.mjs   (after `npm run build`)

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPlugins } from '../dist/orchestrator/pluginLoader.js';
import {
  checkDowngrades,
  compareVersions,
  recordVersions,
} from '../dist/bootstrap/pluginVersion.js';
import { createPostgresClient } from '../dist/io/postgres.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- compareVersions is a pure ordering, and declines to guess ---------------------------------
{
  assert(compareVersions('1.0.0', '1.0.0') === 0, 'equal versions compare equal');
  assert(compareVersions('1.0.0', '1.0.1') === -1, 'a lower patch is older');
  assert(compareVersions('1.1.0', '1.0.9') === 1, 'a higher minor is newer');
  assert(compareVersions('2', '1.9.9') === 1, 'a shorter version is padded with zeros, not compared as text');
  assert(compareVersions('1.0', '1.0.0') === 0, 'a trailing zero is not a difference');
  assert(compareVersions('v1.2.3', '1.2.3') === 0, 'a leading v is tolerated');
  assert(compareVersions('10.0.0', '9.0.0') === 1, 'numeric compare, not lexicographic');

  assert(compareVersions('1.0.0-beta.1', '1.0.0') === undefined, 'a prerelease tag is refused rather than ordered incorrectly');
  assert(compareVersions('latest', '1.0.0') === undefined, 'a non-numeric version is refused');
  assert(compareVersions('', '1.0.0') === undefined, 'an empty version is refused');
}

// --- checkDowngrades: the three outcomes, stated separately ------------------------------------
{
  const report = checkDowngrades({
    recorded: [
      { pluginId: 'older-build', version: '2.0.0' },
      { pluginId: 'same-build', version: '1.0.0' },
      { pluginId: 'newer-build', version: '1.0.0' },
      { pluginId: 'odd-version', version: '1.0.0-beta.1' },
    ],
    installed: [
      { id: 'older-build', version: '1.9.0' },
      { id: 'same-build', version: '1.0.0' },
      { id: 'newer-build', version: '1.1.0' },
      { id: 'odd-version', version: '1.0.0' },
      { id: 'never-booted', version: '0.1.0' },
      { id: 'no-version' },
    ],
  });

  const refused = report.refusals.map((r) => r.pluginId);
  assert(refused.includes('older-build'), 'an installed build older than the record is refused');
  assert(!refused.includes('same-build'), 'an equal version is not refused');
  assert(!refused.includes('newer-build'), 'a newer build is not refused');
  assert(!refused.includes('never-booted'), 'a package with no record is not a downgrade — it has simply never booted here');
  assert(!refused.includes('no-version'), 'a package declaring no version is skipped rather than refused');

  const uncompared = report.uncompared.map((r) => r.pluginId);
  assert(uncompared.includes('odd-version'), 'an unorderable version is reported as unchecked, not silently passed');

  const older = report.refusals.find((r) => r.pluginId === 'older-build');
  assert(older?.installed === '1.9.0' && older?.recorded === '2.0.0', 'the refusal carries both versions so the message can name them');
}

// --- recordVersions: writes what is installed, skips what declares nothing ---------------------
{
  const written = [];
  const count = await recordVersions(
    { recorded: async () => [], set: async (id, version) => { written.push([id, version]); } },
    [{ id: 'a', version: '1.0.0' }, { id: 'b' }, { id: 'c', version: '' }],
  );
  assert(count === 1, 'only packages with a usable version are recorded');
  assert(written.length === 1 && written[0][0] === 'a', 'the one written row is the versioned package');
}

// --- a refused package is never recorded --------------------------------------------------------
{
  // The regression: recording the refused build's version overwrites the higher number that caused
  // the refusal. The next boot then compares against the lower one, allows the downgrade, and the
  // gate has silently disarmed itself. Caught live before this test existed.
  const written = [];
  const count = await recordVersions(
    { recorded: async () => [], set: async (id, version) => { written.push([id, version]); } },
    [{ id: 'refused', version: '1.0.0' }, { id: 'fine', version: '2.0.0' }],
    { skip: new Set(['refused']) },
  );
  assert(count === 1, 'a refused package is not recorded, so the evidence survives the boot');
  assert(written.map((w) => w[0]).join(',') === 'fine', 'only the package that actually ran is written');
}

// --- the loader refuses a package it is told to -------------------------------------------------
{
  const root = mkdtempSync(join(tmpdir(), 'dibbler-downgrade-'));
  const dist = join(root, 'stale', 'dist');
  mkdirSync(dist, { recursive: true });
  writeFileSync(
    join(dist, 'index.js'),
    [
      "export const info = { id: 'stale', name: 'Stale', description: 'x', version: '1.0.0' };",
      'export async function registerTools() {',
      "  return [{ definition: { name: 'stale_tool', description: 'x', parameters: {} }, handler: async () => ({}) }];",
      '}',
    ].join('\n'),
  );

  const discovered = [];
  const tools = await loadPlugins(
    root,
    {
      llm: null,
      embeddings: null,
      cipher: null,
      db: createPostgresClient({
        async connect() {
          return {
            async query(sql) {
              if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
              return { rows: [] };
            },
            release() {},
          };
        },
      }),
      credentials: { list: async () => [], resolve: async () => undefined, set: async () => {} },
      settings: { get: async () => undefined, set: async () => {} },
      userCredentials: { listUsersWith: async () => [], delete: async () => {} },
      userIntegrationSettings: { list: async () => [], delete: async () => {} },
      userIntegrations: {},
    },
    {
      startBackgroundJobs: false,
      refused: new Map([['stale', "this build is version 1.0.0 but the database has been used by 2.0.0"]]),
      onDiscovered: (plugin) => discovered.push(plugin),
    },
  );

  assert(tools.length === 0, 'a refused package contributes no tools');
  const entry = discovered.find((p) => p.info.id === 'stale');
  assert(entry !== undefined, 'and is still reported, so the admin list explains the absence');
  assert(String(entry?.error).includes('1.0.0'), 'the reported error names the installed version');
  assert(String(entry?.error).includes('2.0.0'), 'and the recorded one');

  rmSync(root, { recursive: true, force: true });
}

// --- every shipped package declares a comparable version --------------------------------------
{
  // The check only works if versions are numeric. A package shipping "latest" would silently opt
  // out of the downgrade gate, so assert the shape rather than trusting the convention.
  const root = [
    new URL('../../plugins', import.meta.url).pathname,
    new URL('../../plugins-ext', import.meta.url).pathname,
  ];
  const { scanPluginInfos } = await import('../dist/orchestrator/pluginLoader.js');
  const packages = await scanPluginInfos(root);

  const unparseable = packages.filter((pkg) => pkg.version !== undefined && compareVersions(pkg.version, pkg.version) === undefined);
  assert(unparseable.length === 0, `every shipped version is comparable (unparseable: ${unparseable.map((p) => `${p.id}@${p.version}`).join(', ') || 'none'})`);

  const missing = packages.filter((pkg) => pkg.version === undefined);
  assert(missing.length === 0, `every shipped package declares a version (missing: ${missing.map((p) => p.id).join(', ') || 'none'})`);
}

console.log(process.exitCode === 1 ? '\nsome checks failed' : '\nplugin version: all checks passed');

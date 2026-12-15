// Proves the host-API version gate: a package written against a different PluginInfo contract is
// refused at load with a message naming the field, rather than half-registering and failing later.
//
// This is the check that makes future manifest changes safe. Without it, removing or repurposing a
// field would produce packages that load, register, and then behave subtly wrong — the failure
// would surface on a request, with no path back to "this package was written for an older host".
//
// Run: node orchestrator/scripts/verify-plugin-api-version.mjs   (after `npm run build`)

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOST_PLUGIN_API_VERSION, loadPlugins, scanPluginInfos } from '../dist/orchestrator/pluginLoader.js';
import { createPostgresClient } from '../dist/io/postgres.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

/** A pool that answers only the four registry inserts the loader issues for a declared name. */
function createFakePool() {
  return {
    async connect() {
      return {
        async query(sql) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (/^insert into (setting_keys|credential_names|user_credential_names|user_integration_setting_keys)/.test(sql.trim())) {
            return { rows: [] };
          }
          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

const deps = {
  llm: { complete: async () => ({ content: '', toolCalls: [] }), listModels: async () => [] },
  embeddings: { name: 'stub', dimension: 8, embed: async (texts) => texts.map(() => []) },
  cipher: { encrypt: (v) => v, decrypt: (v) => v },
  db: createPostgresClient(createFakePool()),
  credentials: { list: async () => [], resolve: async () => undefined, set: async () => {} },
  settings: { get: async () => undefined, set: async () => {} },
  userCredentials: {
    resolve: async () => undefined,
    resolveWithMeta: async () => undefined,
    list: async () => [],
    listUsersWith: async () => [],
    set: async () => {},
    delete: async () => {},
  },
  userIntegrationSettings: { get: async () => undefined, set: async () => {}, delete: async () => {}, list: async () => [] },
  userIntegrations: {
    gmail: async () => undefined,
    googleCalendar: async () => undefined,
    notion: async () => undefined,
  },
};

/** Write a scratch plugins directory with the given package sources. */
function scratchPackages(packages) {
  const root = mkdtempSync(join(tmpdir(), 'dibbler-api-version-'));
  for (const [name, infoFields] of Object.entries(packages)) {
    const dist = join(root, name, 'dist');
    mkdirSync(dist, { recursive: true });
    writeFileSync(
      join(dist, 'index.js'),
      [
        `export const info = ${JSON.stringify({ id: name, name, description: 'x', ...infoFields })};`,
        'export async function registerTools() {',
        `  return [{ definition: { name: '${name}_tool', description: 'x', parameters: {} }, handler: async () => ({}) }];`,
        '}',
      ].join('\n'),
    );
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

// --- the host's contract is stated in one place -------------------------------------------------
assert(HOST_PLUGIN_API_VERSION === '1', `the host implements PluginInfo apiVersion 1 (got '${HOST_PLUGIN_API_VERSION}')`);

// --- 1. a matching apiVersion loads ------------------------------------------------------------
{
  const scratch = scratchPackages({ good: { apiVersion: '1' } });
  const tools = await loadPlugins(scratch.root, deps, { startBackgroundJobs: false });
  assert(tools.length === 1, 'a package declaring the host apiVersion loads normally');
  assert(tools[0].definition.name === 'good_tool', 'and contributes its tools');
  scratch.cleanup();
}

// --- 2. an absent apiVersion loads (written before versioning existed) -------------------------
{
  const scratch = scratchPackages({ unversioned: {} });
  const tools = await loadPlugins(scratch.root, deps, { startBackgroundJobs: false });
  assert(tools.length === 1, 'a package with no apiVersion still loads — absence means "predates versioning", the only value that can be assumed compatible');
  scratch.cleanup();
}

// --- 3. a different apiVersion is refused, and reported ----------------------------------------
{
  const scratch = scratchPackages({ 'too-new': { apiVersion: '2' } });
  const discovered = [];
  const tools = await loadPlugins(scratch.root, deps, {
    startBackgroundJobs: false,
    onDiscovered: (plugin) => discovered.push(plugin),
  });
  assert(tools.length === 0, "a package declaring a future apiVersion contributes no tools");
  const entry = discovered.find((plugin) => plugin.info.id === 'too-new');
  assert(entry !== undefined, 'and is still reported, so the admin list can show why it is missing');
  assert(String(entry?.error).includes("apiVersion '2'"), 'the error names the version the package declared');
  assert(String(entry?.error).includes("implements '1'"), 'the error names what the host implements');
  scratch.cleanup();
}

// --- 4. a mismatch does not stop its siblings --------------------------------------------------
{
  const scratch = scratchPackages({ 'too-new': { apiVersion: '2' }, fine: { apiVersion: '1' } });
  const tools = await loadPlugins(scratch.root, deps, { startBackgroundJobs: false });
  assert(tools.length === 1, 'a refused package does not prevent a compatible sibling from loading');
  assert(tools[0].definition.name === 'fine_tool', 'the sibling is the one that loaded');
  scratch.cleanup();
}

// --- 5. the scan pass agrees, so a refused package is never seeded -----------------------------
{
  // If scanPluginInfos returned an incompatible package, decideEnablement would seed it as
  // installed and the admin list would offer a checkbox for something that cannot load.
  const scratch = scratchPackages({ 'too-new': { apiVersion: '2' }, fine: { apiVersion: '1' } });
  const defaults = await scanPluginInfos(scratch.root);
  const ids = defaults.map((pkg) => pkg.id);
  assert(!ids.includes('too-new'), 'the scan pass excludes a refused package, so it is never seeded as installed');
  assert(ids.includes('fine'), 'the scan pass keeps a compatible one');
  scratch.cleanup();
}

// --- 6. every shipped package declares the current contract -----------------------------------
{
  const realDir = [
    new URL('../../plugins', import.meta.url).pathname,
    new URL('../../plugins-ext', import.meta.url).pathname,
  ];
  const defaults = await scanPluginInfos(realDir);
  assert(defaults.length > 0, `the real plugins directory scans (${defaults.length} packages)`);

  // Load them for real and assert none is refused — the whole point of the version field is that
  // a shipped package states a contract the host honours.
  const discovered = [];
  await loadPlugins(realDir, deps, { startBackgroundJobs: false, onDiscovered: (plugin) => discovered.push(plugin) });
  const refused = discovered.filter((plugin) => String(plugin.error ?? '').includes('apiVersion'));
  assert(refused.length === 0, `no shipped package is refused for its apiVersion (refused: ${refused.map((p) => p.info.id).join(', ') || 'none'})`);

  const noApi = discovered.filter((plugin) => plugin.info.apiVersion === undefined);
  assert(noApi.length === 0, `every shipped package declares apiVersion (missing: ${noApi.map((p) => p.info.id).join(', ') || 'none'})`);

  const noVersion = discovered.filter((plugin) => plugin.info.version === undefined);
  assert(noVersion.length === 0, `every shipped package declares version (missing: ${noVersion.map((p) => p.info.id).join(', ') || 'none'})`);
}

console.log(process.exitCode === 1 ? '\nsome checks failed' : '\nplugin api version: all checks passed');

// Proves GET /v1/plugins: the member-facing catalogue the app menu reads.
//
// The distinction that matters is against /v1/admin/plugins. That route answers "what would turning
// this off do" — tool counts, dependency graphs, load errors — and is admin-gated. This one answers
// "which add-ons contribute a view, and are they on", which every member needs the moment they open
// the menu. The assertions here are the three ways those two could wrongly converge:
//
//   - the payload leaking admin material (tool names, errors) into a member-facing response
//   - a tools-only package appearing when the menu has nothing to show for it
//   - a package that FAILED to load reporting itself enabled because its state row says so
//
// Run: node orchestrator/scripts/verify-plugin-catalog.mjs   (after `npm run build`)

import { handlePluginCatalog } from '../dist/server/pluginCatalogRoutes.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function createResponse() {
  const record = { status: 0, body: null };
  return {
    record,
    writeHead(status) { record.status = status; },
    end(payload) { if (payload) record.body = JSON.parse(payload); },
    json(status, body) { record.status = status; record.body = body; },
  };
}

function createRequest() {
  return { headers: { authorization: 'Bearer test' } };
}

function plugin(id, extra = {}) {
  return {
    info: { id, name: id[0].toUpperCase() + id.slice(1), description: 'x', ...extra },
    directory: id,
    disabled: false,
    toolNames: [],
    hasJobs: false,
  };
}

// The route authenticates through httpUtils.authenticate, which asks the key store to map a bearer
// token to a member (`userIdForKey`) and the Access resolver for an identity. Both are stubbed with
// the exact surface authenticate calls, so the route's own logic is what is under test.
const deps = (plugins, rows) => ({
  plugins,
  pluginState: { enabledRows: async () => rows, set: async () => {}, seed: async () => 0 },
  apiKeys: { userIdForKey: () => 'user-1', list: () => [] },
  accessIdentity: { resolveAccess: async () => undefined },
});

// --- 1. only view-contributing packages are listed ------------------------------------------
{
  const res = createResponse();
  await handlePluginCatalog(createRequest(), res, deps([
    plugin('email', { surfaces: { tools: true, views: [{ type: 'email' }] } }),
    plugin('weather', { surfaces: { tools: true } }),
    plugin('lists'),
  ], []));
  assert(res.record.status === 200, 'the catalogue answers 200');
  const ids = res.record.body.plugins.map((p) => p.id);
  assert(ids.includes('email'), 'a package contributing a view is listed');
  assert(!ids.includes('weather'), 'a tools-only package is omitted — the menu has nothing to show for it');
  assert(!ids.includes('lists'), 'a core package with no declared view is omitted');
}

// --- 2. enabled reflects the state row, and the package default without one ------------------
{
  const res = createResponse();
  await handlePluginCatalog(createRequest(), res, deps([
    plugin('email', { surfaces: { views: [{ type: 'email' }] } }),
    plugin('quotes', { enabledByDefault: true, surfaces: { views: [{ type: 'habits', sections: ['quotes'] }] } }),
  ], [{ pluginId: 'email', enabled: false }]));
  const byId = Object.fromEntries(res.record.body.plugins.map((p) => [p.id, p]));
  assert(byId.email.enabled === false, 'an explicit disabled row disables the entry');
  assert(byId.quotes.enabled === true, 'no row falls back to enabledByDefault');
}

// --- 3. missing row and missing default means off -------------------------------------------
{
  const res = createResponse();
  await handlePluginCatalog(createRequest(), res, deps([
    plugin('recipes', { surfaces: { views: [{ type: 'recipes' }] } }),
  ], []));
  assert(res.record.body.plugins[0].enabled === false, 'no row and no default means off — opt-in is the add-on rule');
}

// --- 4. a package that failed to load is not "enabled", whatever the row says ---------------
{
  const res = createResponse();
  await handlePluginCatalog(createRequest(), res, deps([
    { ...plugin('email', { surfaces: { views: [{ type: 'email' }] } }), error: 'boom at import time' },
  ], [{ pluginId: 'email', enabled: true }]));
  assert(res.record.body.plugins[0].enabled === false,
    'a failed package reports disabled — the menu describes what is running, not what was intended');
}

// --- 5. sections are carried through --------------------------------------------------------
{
  const res = createResponse();
  await handlePluginCatalog(createRequest(), res, deps([
    plugin('quotes', { surfaces: { views: [{ type: 'habits', sections: ['urge', 'quotes'] }] } }),
  ], [{ pluginId: 'quotes', enabled: true }]));
  const view = res.record.body.plugins[0].views[0];
  assert(view.type === 'habits' && view.sections.join(',') === 'urge,quotes', 'the section list survives, so the view can filter itself');
}

// --- 6. no admin material leaks -------------------------------------------------------------
{
  const res = createResponse();
  await handlePluginCatalog(createRequest(), res, deps([
    { ...plugin('email', { surfaces: { views: [{ type: 'email' }] } }), toolNames: ['search_email', 'get_email'] },
  ], []));
  const serialised = JSON.stringify(res.record.body);
  assert(!serialised.includes('search_email'), 'tool names are not in the member-facing payload');
  assert(!serialised.includes('requires'), 'and neither is the dependency graph');
  const entry = res.record.body.plugins[0];
  assert(
    Object.keys(entry).sort().join(',') === 'enabled,error,id,name,views',
    `the entry shape is id/name/enabled/views plus the loader's error, and nothing else (got ${Object.keys(entry).sort().join(',')})`,
  );
  assert(
    entry.error === null,
    'a healthy package carries error: null, so the client can treat its absence as a failure without guessing',
  );
}

// --- 6b. a failed package is named to a member, not hidden ----------------------------------
{
  // The banner's whole reason for existing: a package the loader skipped removes its tab, and the
  // only other place that appears is admin-gated. So the failure travels to a member — its name and
  // the loader's reason — while nothing about what it could have done does.
  const res = createResponse();
  await handlePluginCatalog(createRequest(), res, deps([
    {
      ...plugin('mailbox', { surfaces: { views: [{ type: 'mail' }] } }),
      error: 'missing registerTools export',
    },
  ], []));

  const entry = res.record.body.plugins[0];
  assert(entry !== undefined, 'a failed package is still in the member payload, so a banner can name it');
  assert(entry.enabled === false, 'reported as not running, whatever the state row says');
  assert(
    entry.error === 'missing registerTools export',
    "and carries the loader's own reason, which is the one sentence that makes it actionable",
  );
}

// --- 6c. a failed tools-only package is reported, a healthy one is not ---------------------
{
  // A package with no view cannot affect the menu, so a healthy one is dropped as noise. A broken one
  // is kept: "Email tools are gone" is exactly the thing a person needs to be told about.
  const res = createResponse();
  await handlePluginCatalog(createRequest(), res, deps([
    { ...plugin('tools-only', { surfaces: { tools: true } }) },
    { ...plugin('broken-tool', { surfaces: { tools: true } }), error: 'threw while loading' },
  ], []));

  const ids = res.record.body.plugins.map((entry) => entry.id);
  assert(!ids.includes('tools-only'), 'a healthy tools-only package adds no menu noise');
  assert(
    ids.includes('broken-tool'),
    'a failed tools-only package is still reported, because its absence is a missing capability',
  );
}

console.log(process.exitCode === 1 ? '\nsome checks failed' : '\nplugin catalogue: all checks passed');

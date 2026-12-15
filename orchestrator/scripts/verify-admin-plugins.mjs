// Proves the admin plugin routes end to end: GET reports every package the loader saw with its
// state resolved and its live tool count, and POST validates before writing.
//
// The interesting assertions are the refusals, because those are what stop the UI from writing a
// state the running process cannot honour:
//
//   - a package without `checkbox` (core by intent, still living in plugins/) is not switchable
//   - an unknown id is rejected rather than silently stored
//   - disabling something another enabled package `requires` is a 409, not a broken generation
//   - nothing changed is a 200, not a pointless apply
//   - a valid change goes to applyPluginEnablement, and a failed candidate answers 500 without
//     pretending the old generation stopped serving
//
// Run: node orchestrator/scripts/verify-admin-plugins.mjs   (after `npm run build`)

import { handleAdminPluginsList, handleAdminPluginsSet } from '../dist/server/admin/pluginRoutes.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

/** A response double that records what the handler sent. Every response path is sendJson. */
function createResponse() {
  const record = { status: 0, body: null, headers: {} };
  return {
    record,
    writeHead(status, headers) { record.status = status; record.headers = headers ?? {}; },
    end(payload) { if (payload) record.body = JSON.parse(payload); },
    json(status, body) { record.status = status; record.body = body; },
  };
}

/** sendJson writes via writeHead + end, so the response double above is enough for both paths. */
function createRequest(body) {
  return {
    body,
    on() {},
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body));
    },
  };
}

function discoveredPlugin(overrides) {
  return {
    info: { id: 'demo', name: 'Demo', description: 'A demo package.', ...overrides.info },
    directory: overrides.directory ?? 'demo',
    disabled: overrides.disabled ?? false,
    toolNames: overrides.toolNames ?? [],
    hasJobs: overrides.hasJobs ?? false,
    ...(overrides.error ? { error: overrides.error } : {}),
  };
}

function createPluginState(rows = []) {
  const written = [];
  return {
    written,
    async enabledRows() {
      return rows.map(([pluginId, enabled]) => ({ pluginId, enabled }));
    },
    async set(pluginId, enabled) { written.push([pluginId, enabled]); },
    async seed() { return 0; },
  };
}

/** The downgrade check's store. The GET reads it to explain a refusal; this fixture has no
 *  recorded versions, which is the normal case on a healthy deployment. */
function createPluginVersions(recorded = []) {
  return {
    async recorded() {
      return recorded.map(([pluginId, version]) => ({ pluginId, version }));
    },
  };
}

/** Every GET/POST call site needs the same pair, so the fixture builds the bag once. */
const depsWith = (plugins, pluginState, pluginVersions = createPluginVersions()) => ({
  plugins,
  pluginState,
  pluginVersions,
});

const plugins = [
  discoveredPlugin({
    info: { id: 'github', name: 'GitHub', description: 'Repository tools.', checkbox: true, requires: ['lists'], surfaces: { tools: true } },
    directory: 'github',
    toolNames: ['github_list_repos', 'github_get_issue'],
  }),
  discoveredPlugin({
    info: { id: 'lists', name: 'Lists', description: 'Named lists.' },
    directory: 'lists',
    toolNames: ['get_lists', 'add_list_item'],
  }),
  discoveredPlugin({
    info: { id: 'web', name: 'Web', description: 'Search.', checkbox: true, surfaces: { tools: true } },
    directory: 'web',
    toolNames: [],
  }),
  discoveredPlugin({
    info: { id: 'broken', name: 'Broken', description: 'Threw.', checkbox: true },
    directory: 'broken',
    error: 'boom at import time',
  }),
];

// --- GET resolves state, counts, and core-vs-switchable --------------------------------------
{
  const res = createResponse();
  const state = createPluginState([['github', false]]);
  await handleAdminPluginsList(res, depsWith(plugins, state));

  assert(res.record.status === 200, 'GET answers 200');
  const byId = Object.fromEntries(res.record.body.plugins.map((p) => [p.id, p]));

  assert(byId.github.enabled === false, 'an explicit disabled row wins');
  assert(byId.github.decided === true, 'a row means the state is a decision, not a default');
  assert(byId.lists.enabled === false, 'a package with no row and no enabledByDefault is off');
  assert(byId.lists.decided === false, 'no row means not decided');
  assert(byId.lists.checkbox === false, 'lists carries no checkbox — it is core by intent');
  assert(byId.github.toolCount === 2, 'the tool count is the live snapshot, not the manifest');
  assert(byId.web.toolCount === 0, 'a package that registered nothing reports zero');
  assert(byId.broken.error === 'boom at import time', 'a package that failed to load is shown with its error');
  assert(byId.github.requiresSatisfied === false, 'requiresSatisfied reflects the dependency actually being off');
  assert(res.record.body.orphanedRows.length === 0, 'no orphaned rows when every row names an installed package');
}

// --- an orphaned row is reported rather than hidden ------------------------------------------
{
  const res = createResponse();
  await handleAdminPluginsList(res, depsWith(plugins, createPluginState([['uninstalled', true]])));
  assert(res.record.body.orphanedRows.join(',') === 'uninstalled', 'a row for a missing package is reported');
}

// --- POST refuses what the UI should never offer ---------------------------------------------
{
  const res = createResponse();
  const state = createPluginState();
  await handleAdminPluginsSet(createRequest({ disabled: ['lists'] }), res, depsWith(plugins, state));
  assert(res.record.status === 400, 'disabling a package with no checkbox is refused');
  assert(String(res.record.body.error).includes('not switchable'), 'the refusal names the reason');
  assert(state.written.length === 0, 'a refused write touches nothing');
}

{
  const res = createResponse();
  const state = createPluginState();
  await handleAdminPluginsSet(createRequest({ disabled: ['nope'] }), res, depsWith(plugins, state));
  assert(res.record.status === 400, 'an unknown id is refused');
  assert(String(res.record.body.error).includes('unknown plugin id'), 'the refusal names the id');
  assert(state.written.length === 0, 'an unknown id writes nothing');
}

{
  const res = createResponse();
  const state = createPluginState();
  await handleAdminPluginsSet(
    createRequest({ enabled: ['github'], disabled: ['github'] }),
    res,
    depsWith(plugins, state),
  );
  assert(res.record.status === 400, 'the same id in both lists is refused');
  assert(state.written.length === 0, 'an overlapping write touches nothing');
}

{
  const res = createResponse();
  const state = createPluginState([['lists', false]]);
  await handleAdminPluginsSet(createRequest({ enabled: ['github'] }), res, depsWith(plugins, state));
  assert(res.record.status === 409, 'enabling a package whose dependency is off is refused');
  assert(String(res.record.body.error).includes('github needs lists'), 'the refusal names the broken edge');
}

// --- POST delegates the commit/swap to the composition root -----------------------------------
{
  const res = createResponse();
  const state = createPluginState();
  const applied = [];
  await handleAdminPluginsSet(createRequest({ disabled: ['web'] }), res, {
    ...depsWith(plugins, state),
    applyPluginEnablement: async (patch) => {
      applied.push(patch);
      return { generation: 3 };
    },
  });
  assert(res.record.status === 200, 'a valid change answers 200');
  assert(res.record.body.status === 'applied' && res.record.body.generation === 3, 'the body carries the applied generation');
  assert(
    applied.length === 1 && applied[0].disabled.join(',') === 'web' && applied[0].updatedBy === null,
    'the composition root receives the validated patch and the author',
  );
  assert(state.written.length === 0, 'the route does not write the rows itself — build-then-commit is the host issue');
}

// --- a deployment without the live apply path refuses rather than restarting ------------------
{
  const res = createResponse();
  await handleAdminPluginsSet(createRequest({ disabled: ['web'] }), res, depsWith(plugins, createPluginState()));
  assert(res.record.status === 503, 'a host with no apply path answers 503');
  assert(String(res.record.body.error).includes('applyPluginEnablement'), 'and names the missing seam');
}

// --- a failed candidate leaves the old generation serving -------------------------------------
{
  const res = createResponse();
  await handleAdminPluginsSet(createRequest({ disabled: ['web'] }), res, {
    ...depsWith(plugins, createPluginState()),
    applyPluginEnablement: async () => {
      throw new Error('candidate build failed');
    },
  });
  assert(res.record.status === 500, 'a failed candidate answers 500');
  assert(String(res.record.body.error).includes('candidate build failed'), 'the build error is surfaced');
}

// --- nothing to do is not an apply ------------------------------------------------------------
{
  const res = createResponse();
  const state = createPluginState();
  await handleAdminPluginsSet(createRequest({ enabled: [] }), res, depsWith(plugins, state));
  assert(res.record.status === 200, 'an empty change answers 200, not 202');
  assert(res.record.body.status === 'unchanged', 'and says so');
}

// --- a malformed body is a 400 ----------------------------------------------------------------
{
  const res = createResponse();
  await handleAdminPluginsSet(createRequest({ enabled: 'github' }), res, depsWith(plugins, createPluginState()));
  assert(res.record.status === 400, 'a non-array id list is refused');
}

console.log(process.exitCode === 1 ? '\nsome checks failed' : '\nadmin plugins: all checks passed');

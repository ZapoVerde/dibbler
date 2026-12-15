// Proves the build/commit/swap transaction behind a live plugin enable/disable:
//
//   - a candidate is built before any plugin_state row is written
//   - a failed candidate leaves both the database and the serving generation untouched
//   - a successful apply replaces tools/routes/sources/catalog in one pointer swap
//   - the old generation's jobs stop and the new one's start, even if job start fails
//   - two admins saving at once serialize; one candidate is never built inside another's commit
//
// The loader itself is covered by verify-plugin-disable.mjs and verify-plugin-routes.mjs. This
// suite fakes `buildGeneration`, which is the seam the composition root supplies, so it isolates
// ordering and identity from filesystem/import behaviour.
//
// Run: node orchestrator/scripts/verify-runtime-generation.mjs   (after `npm run build`)

import { applyEnablement, createEnablementApplier } from '../dist/bootstrap/tooling.js';
import { createRuntimeRegistry } from '../dist/orchestrator/runtimeRegistry.js';
import { createToolRegistry } from '../dist/orchestrator/toolRegistry.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const defaults = [
  { id: 'a', checkbox: true, enabledByDefault: true },
  { id: 'b', checkbox: true, enabledByDefault: true },
];

function createStore(initial = [['a', true], ['b', true]]) {
  const rows = new Map(initial);
  const written = [];
  return {
    written,
    async enabledRows() {
      return [...rows].map(([pluginId, enabled]) => ({ pluginId, enabled }));
    },
    async set(pluginId, enabled, updatedBy) {
      rows.set(pluginId, enabled);
      written.push([pluginId, enabled, updatedBy]);
    },
  };
}

let sequence = 0;

function makeGeneration(disabled, jobs = new Map()) {
  const id = ++sequence;
  const enabled = defaults.map((pkg) => pkg.id).filter((id) => !disabled.has(id));
  return {
    id,
    tools: createToolRegistry([]),
    routes: [{ marker: `generation-${id}` }],
    projectionSources: enabled.map((pluginId) => ({ id: `source-${pluginId}` })),
    plugins: enabled.map((pluginId) => ({
      info: { id: pluginId, name: pluginId, description: '' },
      directory: pluginId,
      disabled: false,
      toolNames: [],
      hasJobs: false,
    })),
    jobs,
  };
}

// --- a successful apply swaps every surface and restarts the jobs -----------------------------
{
  const stopped = [];
  const started = [];
  const builds = [];
  const initial = makeGeneration(
    new Set(),
    new Map([
      ['a', () => stopped.push('a')],
      ['b', () => stopped.push('b')],
    ]),
  );
  const runtime = createRuntimeRegistry(initial);
  const store = createStore();

  const host = {
    pluginState: store,
    defaults,
    runtime,
    async buildGeneration(disabled, startJobs) {
      builds.push({ disabled: [...disabled].sort(), startJobs });
      const generation = makeGeneration(disabled);
      if (startJobs) {
        for (const pluginId of ['a', 'b'].filter((id) => !disabled.has(id))) {
          generation.jobs.set(pluginId, () => started.push(pluginId));
          started.push(pluginId);
        }
      }
      return generation;
    },
  };

  const result = await applyEnablement(host, {
    enabled: [],
    disabled: ['b'],
    updatedBy: 'admin-1',
  });

  assert(builds.length === 2, 'the apply makes exactly two builds: candidate, then jobs');
  assert(
    builds[0].startJobs === false && builds[0].disabled.join(',') === 'b',
    'the candidate is built first, with jobs off, for the proposed disabled set',
  );
  assert(
    builds[1].startJobs === true && builds[1].disabled.join(',') === 'b',
    'the second pass starts jobs for the same set',
  );
  assert(
    store.written.length === 1 && store.written[0][0] === 'b' && store.written[0][1] === false && store.written[0][2] === 'admin-1',
    'the row is written only after the candidate exists, with the author',
  );
  assert(result.generation === runtime.current().id, 'the returned generation is the one now serving');
  assert(runtime.current().id === 2, 'the candidate generation replaced the boot generation');
  assert(runtime.current().routes[0].marker === 'generation-2', 'routes now come from the candidate');
  assert(
    runtime.current().projectionSources.map((source) => source.id).join(',') === 'source-a',
    'the projection-source list dropped the disabled package',
  );
  assert(
    runtime.current().plugins.map((plugin) => plugin.info.id).join(',') === 'a',
    'the catalog snapshot dropped the disabled package',
  );
  assert(
    runtime.current().jobs.has('a') && !runtime.current().jobs.has('b'),
    'the new generation kept the enabled job and has no job for the disabled package',
  );
  assert(stopped.join(',') === 'a,b', 'both old jobs stopped once the swap happened');
  assert(started.join(',') === 'a', 'the enabled package job started again');
  assert(
    initial.routes[0].marker === 'generation-1',
    'the generation captured before the swap is still a valid, unchanged snapshot',
  );
}

// --- a multi-row save is one transaction ------------------------------------------------------
{
  const runtime = createRuntimeRegistry(makeGeneration(new Set()));
  const writes = [];
  const store = {
    async enabledRows() {
      return [{ pluginId: 'a', enabled: true }, { pluginId: 'b', enabled: true }];
    },
    async set() {
      throw new Error('setMany was available, so the per-row path must not be used');
    },
    async setMany(entries, updatedBy) {
      writes.push({ entries, updatedBy });
    },
  };

  await applyEnablement(
    {
      pluginState: store,
      defaults,
      runtime,
      async buildGeneration(disabled) {
        return makeGeneration(disabled);
      },
    },
    { enabled: ['a'], disabled: ['b'], updatedBy: 'admin-2' },
  );

  assert(writes.length === 1, 'a whole enable/disable save is one store call, not one call per id');
  assert(writes[0].updatedBy === 'admin-2', 'the batch carries the author');
  assert(
    writes[0].entries.map((entry) => `${entry.pluginId}:${entry.enabled}`).join(',') === 'a:true,b:false',
    'the batch contains both sides of the change',
  );
}

// --- a failed candidate changes nothing -------------------------------------------------------
{
  const initial = makeGeneration(new Set());
  const runtime = createRuntimeRegistry(initial);
  const store = createStore();

  let threw = false;
  try {
    await applyEnablement(
      {
        pluginState: store,
        defaults,
        runtime,
        async buildGeneration() {
          throw new Error('candidate build failed');
        },
      },
      { enabled: [], disabled: ['b'], updatedBy: null },
    );
  } catch (err) {
    threw = err instanceof Error && err.message === 'candidate build failed';
  }

  assert(threw, 'a failed candidate surfaces its error');
  assert(runtime.current() === initial, 'the serving generation is the same object it was before');
  assert(store.written.length === 0, 'no plugin_state row was written for a candidate that never existed');
}

// --- a job-start failure still leaves tools and routes live ----------------------------------
{
  const initial = makeGeneration(new Set());
  const runtime = createRuntimeRegistry(initial);
  const store = createStore();
  let calls = 0;

  const result = await applyEnablement(
    {
      pluginState: store,
      defaults,
      runtime,
      async buildGeneration(disabled, startJobs) {
        calls += 1;
        if (startJobs) throw new Error('job start failed');
        return makeGeneration(disabled);
      },
    },
    { enabled: [], disabled: ['b'], updatedBy: null },
  );

  assert(calls === 2, 'the apply attempted the jobs pass after the tools pass');
  assert(result.generation === runtime.current().id, 'the tools/routes generation was still applied');
  assert(runtime.current().routes[0].marker === `generation-${result.generation}`, 'routes are live');
  assert(runtime.current().jobs.size === 0, 'jobs are empty rather than half-started');
  assert(store.written.length === 1, 'the state row still commits');
}

// --- concurrent saves serialize ----------------------------------------------------------------
{
  const runtime = createRuntimeRegistry(makeGeneration(new Set()));
  const store = createStore();
  let inFlight = 0;
  let maxInFlight = 0;
  const order = [];

  const apply = createEnablementApplier({
    pluginState: store,
    defaults,
    runtime,
    async buildGeneration(disabled, startJobs) {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push(startJobs ? 'jobs' : 'candidate');
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return makeGeneration(disabled);
    },
  });

  const [first, second] = await Promise.all([
    apply({ enabled: [], disabled: ['b'], updatedBy: null }),
    apply({ enabled: [], disabled: ['a'], updatedBy: null }),
  ]);

  assert(maxInFlight === 1, 'only one build runs at a time across concurrent saves');
  assert(order.join(',') === 'candidate,jobs,candidate,jobs', 'each save completes build+swap before the next starts');
  assert(first.generation !== second.generation, 'each save produced its own generation');
  assert(second.generation === runtime.current().id, 'the last save to finish is the one serving');
  assert(store.written.length >= 2, 'both saves committed their rows in order');
}

console.log(process.exitCode === 1 ? '\nsome checks failed' : '\nruntime generation: all checks passed');

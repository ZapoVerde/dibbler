/**
 * @file orchestrator/src/bootstrap/tooling.ts
 * @stamp 2026-11-13
 * @architectural-role Orchestrator — loads plugins and owns the swappable runtime generation
 * @description
 * The fifth startup phase. It receives the plugin roots already resolved by index.ts (the only
 * place that may compute an import.meta.url-relative path, because its own location sets the base),
 * dynamically loads every plugin present there, adds the core tools that need the agent identity,
 * and builds the first RuntimeGeneration the HTTP server, turn worker and dispatch loop share.
 *
 * A generation is not a boot-only value any more. `applyPluginEnablement` builds a candidate off to
 * the side (jobs not started), writes `plugin_state` only after that build succeeds, swaps the
 * RuntimeRegistry pointer, and then stops the old generation's jobs and starts the new one's. An
 * in-flight turn keeps the registry it captured; the next request or tick sees the new one. That is
 * what lets the admin enable/disable save answer 200 instead of restarting the process.
 *
 * Core tools are assembled here, the composition root's tooling phase, so run_sql never reaches a
 * plugin. They are empty unless the optional agent database exists (fail closed). They do not depend
 * on plugin state, so every generation reuses the same instances.
 *
 * @api-declaration
 * loadTooling(persistence, models, pluginRoots) — the RuntimeRegistry plus the stores the admin
 *   surface reads; binds the python sandbox only when its boot probe succeeded.
 * Tooling.applyPluginEnablement(patch) — build/commit/swap/restart-jobs for one enablement save.
 *
 * @contract
 *   assertions:
 *     purity:          impure (dynamic plugin import, Postgres writes for keys/assets/state, timers)
 *     state_ownership: [the RuntimeRegistry and the jobs each generation started]
 *     external_io:     [filesystem/plugin dynamic import, Postgres]
 */

import {
  loadPlugins,
  scanPluginInfos,
  type DiscoveredPlugin,
  type PluginAuthn,
  type PluginRouteFamily,
} from '../orchestrator/pluginLoader.js';
import type { PluginRoots } from '../orchestrator/pluginRoots.js';
import { reconcileRegistryOwners, registerCoreKeyConsumers } from '../orchestrator/keyRegistry.js';
import { readUserCredential } from '../io/userCredentials.js';
import type { UserCredentialName } from '../io/userCredentials.js';
import { composeProjectionSources, type ProjectionSource } from '../io/projectionSources.js';
import { authenticate, isAdminAuthorized } from '../server/httpUtils.js';
import { isAdminIn } from '../io/users.js';
import { requireEnv } from './environment.js';
import { createToolRegistry } from '../orchestrator/toolRegistry.js';
import { createCoreTools } from '../tools/coreTools.js';
import { recoveryConfigFromEnv } from '../io/recoveryCheckpoints.js';
import { log } from '../io/logger.js';
import {
  createPluginStateStore,
  databaseHasHousehold,
  decideEnablement,
  resolveDisabled,
  type PackageDefaults,
  type PluginStateStore,
} from './pluginState.js';
import {
  checkDowngrades,
  createPluginVersionStore,
  recordVersions,
  reportDowngrades,
  type PluginVersionStore,
} from './pluginVersion.js';
import type { PersistenceContext } from './persistence.js';
import type { ModelRuntime } from './modelRuntime.js';
import { createVisionModelResolver } from './modelRuntime.js';
import { composeRoutes } from '../orchestrator/pluginRoutes.js';
import {
  createRuntimeRegistry,
  type RuntimeGeneration,
  type RuntimeRegistry,
} from '../orchestrator/runtimeRegistry.js';

/** A plugin enable/disable save, already validated by the admin route (known ids, checkbox, the
 *  `requires` graph). The composition root owns the build-then-commit ordering. */
export interface ApplyPluginEnablementPatch {
  enabled: string[];
  disabled: string[];
  updatedBy: string | null;
}

export interface Tooling {
  /** The current tool/route/source/job generation. Readers ask for it per request or tick; a swap
   *  is visible to the next unit of work and invisible to one already in flight. */
  runtime: RuntimeRegistry;
  /** Per-add-on enablement, shared with the HTTP surface so the list and the write agree. */
  pluginState: PluginStateStore;
  /** The newest version each package has run at here. Read by the downgrade check and by purge. */
  pluginVersions: PluginVersionStore;
  /** Rebuild the tool surface from `plugin_state` without restarting. The candidate is built before
   *  any row is written, so a package that cannot load leaves both the database and the running
   *  generation unchanged. Concurrent saves are serialized. */
  applyPluginEnablement: (patch: ApplyPluginEnablementPatch) => Promise<{ generation: number }>;
}

export async function loadTooling(
  persistence: PersistenceContext,
  models: ModelRuntime,
  pluginsDir: PluginRoots,
): Promise<Tooling> {
  const { db, cipher, credentials, settings, apiKeys, accessIdentity } = persistence;

  /**
   * The two auth seams a package gets: "who is this request, or nobody", and "may they administer".
   * Both delegate to the same core functions every route uses — `authenticate` and
   * `isAdminAuthorized` — so a package cannot answer either question differently, which is the
   * point. It cannot enumerate keys, mint an identity, or read the Access JWT itself.
   *
   * `isAdmin` exists because a package can own an admin surface: the IRC Setup tab is one, and
   * re-implementing the gate in the package would have been two rules to keep in step. It reads
   * the admin key from the same env value the server was started with.
   */
  const authn: PluginAuthn = {
    resolveUserId: (req) => authenticate(req, apiKeys, accessIdentity),
    isAdmin: (req) =>
      isAdminAuthorized(req, requireEnv('DIBBLER_ADMIN_API_KEY'), accessIdentity, (userId) =>
        db.withSystemScope((session) => isAdminIn(session, userId)),
      ),
  };

  const pluginState = createPluginStateStore(db);
  const pluginVersions = createPluginVersionStore(db);

  // Scan first: the enablement decision needs each package's own defaults, and the seed needs the
  // full id list. `loadPlugins` imports these same modules moments later, so Node's module cache
  // makes the second pass free.
  const defaults = await scanPluginInfos(pluginsDir);

  // Seed-then-resolve lives in pluginState.decideEnablement, in that order, because getting it the
  // other way round produces one confusing boot (every add-on missing) rather than an error.
  const { disabled, unknown } = await decideEnablement({
    store: pluginState,
    defaults,
    hasHousehold: await databaseHasHousehold(db),
  });
  if (unknown.length > 0) {
    log.warn(
      `plugin_state names ${unknown.length} package(s) that are not installed: ${unknown.join(', ')} — ` +
        'their data may still exist (docs/modularity.md §11); ignore or purge',
    );
  }

  // Refuse a build older than the data BEFORE loading anything. The refusal is checked and reported
  // here, then handed to the loader so the refused packages are reported through the same `error`
  // channel a failed import uses — one place in the admin list for "this package exists but is not
  // running".
  const downgrades = checkDowngrades({
    recorded: await pluginVersions.recorded(),
    installed: defaults,
  });
  reportDowngrades(downgrades);
  const refused = new Map(downgrades.refusals.map((item) => [
    item.pluginId,
    `this build is version ${item.installed} but the database has been used by ${item.recorded} — ` +
      `install ${item.recorded} or newer, or purge the package's data (docs/modularity.md §11)`,
  ]));

  /** The deps every package sees. The stores are stable across generations, and `models.llm` is the
   *  live façade, so a rebuild does not need to rewire anything it is handed. */
  const hostDeps = {
    llm: models.llm,
    embeddings: models.embeddings,
    cipher,
    db,
    credentials,
    settings,
    llmConnections: models.llmConnections,
    groundingConnections: models.groundingConnections,
    visionConnections: models.visionConnections,
    userIntegrations: persistence.userIntegrations,
    userCredentials: persistence.userCredentials,
    userIntegrationSettings: persistence.userIntegrationSettings,
    // The one read a package's `secrets.userCredential` performs. Supplied as a function rather
    // than the store so the loader can hand packages a capability without handing them the cipher.
    readUserCredential: (session: Parameters<typeof readUserCredential>[0], name: string) =>
      readUserCredential(session, name as UserCredentialName, cipher),
    authn,
  };

  // Core tools that need the agent identity (docs/agent-sql.md Block B). Assembled here, the
  // composition root, so run_sql never reaches a plugin; empty unless agentDb exists (fail closed).
  // They do not depend on plugin state, so every generation reuses the same instances.
  const coreTools = createCoreTools({
    agentDb: persistence.agentDb,
    db,
    recovery: recoveryConfigFromEnv(),
    imageConnections: models.imageConnections,
    readImage: {
      db,
      settings,
      chatStore: models.chatImageStore,
      visionStore: models.visionStore,
      visionModels: async () => {
        const rows = await models.visionConnections.list();
        return rows.map((connection) => ({
          id: `${connection.id}:${connection.model}`,
          connectionId: connection.id,
          connectionName: connection.name,
          model: connection.model,
          isActive: connection.isActive,
        }));
      },
      llmForVisionModel: createVisionModelResolver({ visionConnections: models.visionConnections, db, settings }),
    },
    python: models.pythonAvailable ? models.pythonSandbox : undefined,
    artifacts: models.artifacts,
    settings,
  });

  function warnDuplicateSource(duplicate: ProjectionSource): void {
    log.warn(
      `plugin "${duplicate.pluginId ?? '?'}" registered projection source "${duplicate.id}", which a ` +
        'source earlier in the list already provides — ignored (a package may not shadow a core source)',
    );
  }

  let nextGenerationId = 0;

  /**
   * Build one complete tool surface without starting jobs. The loader imports and validates every
   * package (cached modules after the first pass), registers its key names and purge assets, and
   * returns its tools/routes/sources. Building is cheap and safe; `startJobs` is the side-effect
   * switch.
   */
  async function buildGeneration(
    disabledIds: ReadonlySet<string>,
    startJobs: boolean,
  ): Promise<RuntimeGeneration> {
    const discovered: DiscoveredPlugin[] = [];
    const jobs = new Map<string, () => void>();
    const families: PluginRouteFamily[] = [];
    const sources: ProjectionSource[] = [];
    const pluginTools = await loadPlugins(pluginsDir, hostDeps, {
      disabled: disabledIds,
      refused,
      startBackgroundJobs: startJobs,
      onDiscovered: (plugin) => discovered.push(plugin),
      registerStop: (id, stop) => jobs.set(id, stop),
      registerRoutes: (family) => families.push(family),
      registerProjectionSources: (source) => sources.push(source),
    });

    return {
      id: ++nextGenerationId,
      tools: createToolRegistry([...pluginTools, ...coreTools]),
      routes: composeRoutes(families),
      // Core's sources first, then the enabled packages'. Composed here rather than at each
      // consumer so the loop, the HTTP route and any fixture all run the same list.
      projectionSources: composeProjectionSources(sources, warnDuplicateSource),
      plugins: discovered,
      jobs,
    };
  }

  const runtime = createRuntimeRegistry(await buildGeneration(disabled, true));

  // Core's own consumer rows: the names the platform reads but a package declares. Registered after
  // the plugin pass so the packages that own them exist first; idempotent, never deleted.
  const coreConsumers = await registerCoreKeyConsumers(db);
  if (coreConsumers > 0) {
    log.info(`recorded ${coreConsumers} key consumer(s) owned by core itself`);
  }

  // Then correct the display-only `owner` against the consumer rows now that every package has
  // registered. One pass rather than per-insert, so the result does not depend on load order.
  const ownersCorrected = await reconcileRegistryOwners(db);
  if (ownersCorrected > 0) {
    log.info(`corrected the recorded owner of ${ownersCorrected} registry name(s)`);
  }

  // Record AFTER the check and after a successful load, never before: recording first would erase
  // the evidence the check needs, and a package that failed to load has not actually run.
  const recorded = await recordVersions(pluginVersions, defaults, {
    skip: new Set(downgrades.refusals.map((item) => item.pluginId)),
  });
  if (recorded > 0) {
    log.info(`recorded the running version of ${recorded} package(s) for the downgrade check`);
  }

  const applyPluginEnablement = createEnablementApplier({
    pluginState,
    defaults,
    runtime,
    buildGeneration,
  });

  return { runtime, pluginState, pluginVersions, applyPluginEnablement };
}

/** The pieces the apply path needs, kept explicit so it can be tested without a process boot. */
export interface EnablementApplierHost {
  pluginState: PluginStateStore;
  defaults: readonly PackageDefaults[];
  runtime: RuntimeRegistry;
  /** Build a generation for one set of disabled ids; `startJobs` decides whether timers start. */
  buildGeneration: (disabled: ReadonlySet<string>, startJobs: boolean) => Promise<RuntimeGeneration>;
}

/**
 * Build, commit, swap, restart jobs — the whole enable/disable transaction. Exported for
 * verify-runtime-generation.mjs; the composition root supplies the real loader and stores.
 *
 * Order is the promise: the candidate exists before any row is written, so a failed build leaves
 * both the database and the serving generation as they were. Only after the commit does the old
 * generation stop its jobs; a stop that throws is logged and does not abort the swap.
 */
export async function applyEnablement(
  host: EnablementApplierHost,
  patch: ApplyPluginEnablementPatch,
): Promise<{ generation: number }> {
  const rows = await host.pluginState.enabledRows();
  const effective = new Map(rows.map((row) => [row.pluginId, row.enabled]));
  for (const id of patch.enabled) effective.set(id, true);
  for (const id of patch.disabled) effective.set(id, false);
  const { ids } = resolveDisabled({
    rows: [...effective].map(([pluginId, enabled]) => ({ pluginId, enabled })),
    packages: host.defaults,
  });

  // Build before writing. A package that throws is caught per package by the loader and reported in
  // the candidate's `plugins`; a host-level failure must not leave the database claiming a state the
  // process is not running.
  const candidate = await host.buildGeneration(ids, false);

  const writes = [
    ...patch.enabled.map((pluginId) => ({ pluginId, enabled: true })),
    ...patch.disabled.map((pluginId) => ({ pluginId, enabled: false })),
  ];
  if (host.pluginState.setMany) {
    await host.pluginState.setMany(writes, patch.updatedBy);
  } else {
    for (const entry of writes) await host.pluginState.set(entry.pluginId, entry.enabled, patch.updatedBy);
  }

  const previous = host.runtime.current();
  host.runtime.replace(candidate);
  for (const [id, stop] of previous.jobs) {
    try {
      stop();
    } catch (err) {
      log.warn(`plugin "${id}" stop function threw during reload (continuing)`, err);
    }
  }

  // Start the candidate's jobs. This is a second, jobs-only pass over the same cached modules: the
  // tools/routes it also constructs are discarded. Restarting every job is deliberate — an
  // enable/disable is rare, and a per-package start seam would duplicate the loader's dependency
  // construction. A failure here leaves tools and routes live and logs, rather than rolling back a
  // registry the deployment can already use.
  try {
    const started = await host.buildGeneration(ids, true);
    for (const [id, stop] of started.jobs) candidate.jobs.set(id, stop);
  } catch (err) {
    log.error(
      'plugin jobs failed to start after an enablement change — tools and routes are live; jobs will start on the next reload',
      err,
    );
  }

  log.info(
    `runtime generation ${candidate.id} applied ` +
      `(enabled [${patch.enabled.join(', ')}], disabled [${patch.disabled.join(', ')}])`,
  );
  return { generation: candidate.id };
}

/** Serialize applies. Two admins saving at once must not interleave one candidate's build with
 *  another's commit; a promise chain does that without a lock to leak on a throw. */
export function createEnablementApplier(
  host: EnablementApplierHost,
): (patch: ApplyPluginEnablementPatch) => Promise<{ generation: number }> {
  let queue: Promise<unknown> = Promise.resolve();
  return (patch) => {
    const run = queue.then(
      () => applyEnablement(host, patch),
      () => applyEnablement(host, patch),
    );
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

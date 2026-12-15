/**
 * @file orchestrator/src/orchestrator/pluginLoader.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — dynamic plugin discovery and loading
 * @description
 * Mirrors SillyTavern's own server/plugin-loader.js on purpose (per the build plan's decision to
 * reuse that management style): scan a directory, dynamically import() each subdirectory found
 * there, validate a minimal runtime contract rather than trust a compile-time type. This is what
 * lets the orchestrator package have zero build-time dependency on any specific plugin package —
 * plugins/document-ingestion depends on @dibbler/orchestrator for types, never the reverse,
 * which is what avoids the circular build dependency a static import would otherwise create.
 *
 * A plugin that fails to load — a bad import, a thrown error, a malformed export — is logged
 * and skipped, exactly like ST: one broken plugin never blocks startup or the rest of the
 * plugins, per principles.md §11 (observable failures, not silent or fatal ones).
 *
 * A plugin may optionally export `startBackgroundJobs(deps)` alongside `registerTools` — for
 * work that isn't triggered by a tool call at all, like plugins/lists' Notion reconciliation
 * poll (docs/spec.md §6.4's inbound half) or plugins/calendar's ICS poll (§6.7). Purely additive
 * and optional, the same capability-flag shape as LlmProvider.listModels: most plugins have no
 * need for it and just don't export it. deps.db is the raw PostgresClient (not a pre-scoped
 * DbSession) specifically so a background job can open its own withUserScope session on its own
 * schedule, independent of any request. Awaited (not fire-and-forget) so a plugin needing async
 * setup — e.g. resolving its own named secrets via deps.credentials.resolve() before deciding
 * whether to start a poll timer at all — is caught by the same try/catch as a synchronous one; a
 * plugin that just starts a timer and returns (lists' shape) is unaffected, since awaiting a
 * non-Promise return value resolves immediately.
 *
 * deps.credentials is the same encrypted, write-only secret store index.ts uses to resolve its
 * own provider keys (docs/principles.md §12) — any plugin with its own named secret (e.g.
 * calendar's cozi_ics_url/outlook_ics_url) resolves it the same way, rather than reading
 * process.env directly for anything capability-shaped. deps.settings is the plaintext counterpart
 * (docs/principles.md §13) for a plugin's own non-secret boot-time config (e.g. calendar's
 * calendar_owner_user_id/mask_work_calendar) — DB value if set, its legacy DIBBLER_*-prefixed env
 * var as the fallback otherwise. Only a plugin whose config genuinely has no reason to be
 * DB/Settings-tab-editable reads process.env directly.
 *
 * @api-declaration
 * loadPlugins(pluginRoots, deps, options?) — returns every RegisteredTool every successfully-loaded
 *   plugin contributed, in discovery order, each tagged with that plugin's `info` as its domain
 *   metadata (unless the tool already set one); also awaits each plugin's startBackgroundJobs if
 *   it exports one, unless options.startBackgroundJobs is explicitly false (default true). Before
 *   registerTools, registers whatever setting/credential names the plugin declares on its `info`
 *   (keyRegistry.ts, db/migrations/0113). An enabled package may also contribute route families
 *   (`registerRoutes`) and event-spine sources (`registerProjectionSources`); a disabled one
 *   contributes neither.
 *
 * @contract
 *   assertions:
 *     purity:          impure (filesystem reads, dynamic import, Postgres writes for the key registry)
 *     state_ownership: []
 *     external_io:     [filesystem, each plugin's own dist/index.js, Postgres (key registry only)]
 */

import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pluginDirectories, type PluginRoots } from './pluginRoots.js';
import { log } from '../io/logger.js';
import type { EmbeddingRuntime } from '../io/embeddingSpaces/types.js';
import type { FieldCipher } from '../io/fieldCipher.js';
import type { LlmProvider } from '../io/llm/types.js';
import type { LlmConnectionStore } from '../io/llmConnections/types.js';
import type { GroundingConnectionStore } from '../io/groundingConnections/types.js';
import type { OrchestratorSettingsStore } from '../io/orchestratorSettings.js';
import type { DbSession, PostgresClient } from '../io/postgres.js';
import type { ProviderCredentialStore } from '../io/providerCredentials.js';
import type { UserIntegrationResolver } from '../io/userIntegrations.js';
import type { UserCredentialStore } from '../io/userCredentials.js';
import type { UserIntegrationSettingsStore } from '../io/userIntegrationSettings.js';
import type { RegisteredTool } from './toolRegistry.js';
import type { IncomingMessage } from 'node:http';
import type { Route } from '../server/http/routes/route.js';
import type { ProjectionSource } from '../io/projectionSources.js';
import { registerPluginKeys, type KeyConsumer } from './keyRegistry.js';
import { deriveKeyNames, derivePurgeNames, validateConfig, type PluginConfigEntry } from './pluginConfig.js';
import { registerPluginAssets, type PluginPurgeDeclaration } from './assetRegistry.js';
import { createPluginSecrets, type PluginSecrets } from './pluginSecrets.js';

/**
 * What a package may ask about the caller. Deliberately one method:
 *
 *   - a package's route cannot enumerate keys, mint an identity, or read the Access JWT
 *   - the definition of "authenticated" stays in httpUtils.ts, where principle 4 puts it
 *   - a plugin that needs an identity on its own route asks the same question every core handler
 *     asks, and gets the same answer
 *
 * Optional, so a package that registers no routes keeps working without it — and so a verification
 * fixture does not have to fake an auth stack it never exercises.
 */
export interface PluginAuthn {
  /** The member behind this request, or undefined. Never throws for an unauthenticated caller: a
   *  route answers 401, it does not crash. */
  resolveUserId(req: IncomingMessage): Promise<string | undefined>;
  /** Whether this request may administer the deployment — the same question `isAdminAuthorized`
   *  answers for a core admin route, asked through a seam so a package's admin surface (the IRC
   *  Setup tab is the live one) cannot re-implement the rule and drift from it.
   *
   *  Optional: a fixture without an auth stack supplies neither method, and a package route treats
   *  an absent seam as "not admin" rather than as "allowed". */
  isAdmin?(req: IncomingMessage): Promise<boolean>;
}

/** One family of routes a package contributes, with the manifest names it is declared under. */
export interface PluginRouteFamily {
  pluginId: string;
  /** The `surfaces.routeFamilies` entries this family covers, so a mismatch is reportable. */
  families: readonly string[];
  routes: readonly Route[];
}

/** What the *host* supplies to the loader. Distinct from `PluginDeps` on purpose: the host holds the
 *  cipher, and a package must not. `loadPlugins` builds each package's `PluginDeps` from this by
 *  replacing `cipher` with a `secrets` capability bound to that package's id and declaration
 *  (orchestrator/pluginSecrets.ts). Keeping the two shapes separate is what makes the cipher
 *  impossible for a package to reach: it is not a field it can name. */
export interface PluginHostDeps {
  llm: LlmProvider;
  embeddings: EmbeddingRuntime;
  cipher: FieldCipher;
  db: PostgresClient;
  credentials: ProviderCredentialStore;
  settings: OrchestratorSettingsStore;
  /** Resolves the calling member's own Gmail / Calendar / Notion client. Plugins must use this
   *  rather than a boot-time client: one member's mailbox is not another's to read. */
  userIntegrations: UserIntegrationResolver;
  /** Per-user secret store, used by background loops that must iterate connected members. */
  userCredentials: UserCredentialStore;
  /** Per-user non-secret integration configuration (calendar id, Google sync cursor, Notion data
   *  source), read and written by the per-member sync loops. */
  userIntegrationSettings: UserIntegrationSettingsStore;
  /** Named text-connection registry. Optional so a plugin that never resolves a connection still
   *  loads; a feature that needs one (the email classifier's llm-connection Decision Model) fails
   *  clearly when it is absent. */
  llmConnections?: LlmConnectionStore;
  /** Named grounding connections (Gemini + Google Search). Optional so a deployment that never
   *  wires the family still loads plugins; the web plugin then registers no deep_research tool. */
  groundingConnections?: GroundingConnectionStore;
  /** Present only when the host can resolve request identities. Optional so a fixture without an
   *  auth stack can still load a package that registers no routes. */
  authn?: PluginAuthn;
  /** Reads one per-member credential through a session the caller already scoped. The host supplies
   *  this so `secrets.userCredential` never needs the cipher. */
  readUserCredential(session: DbSession, name: string): Promise<string | undefined>;
}

/** What one package receives. Same as the host's deps minus the cipher, the raw shared credential
 *  store, and the per-member read — plus the capability that replaces all three.
 *
 *  `credentials` is omitted rather than just unused: after pass 5 no package reads it (each one
 *  resolves through `secrets`, which enforces its declaration), so leaving the store on the object
 *  would hand every package a way to enumerate and decrypt the workspace's secrets while the compiler
 *  said it could not. */
export type PluginDeps = Omit<
  PluginHostDeps,
  'cipher' | 'readUserCredential' | 'credentials'
> & {
  /** Shared secrets this package declared, this member's own grants, and sealing for its own
   *  storage. `cipher` and `credentials` are deliberately absent: a package that needs to decrypt
   *  something must ask for a name it declared (orchestrator/pluginSecrets.ts). */
  secrets: PluginSecrets;
};

export interface PluginInfo {
  id: string;
  name: string;
  description: string;
  capabilitySummary?: string;
  /** One declaration per name this package owns — its kind, scope, label, help, whether it is
   *  required, and the default. Everything else is derived from it: the four registry writes, the
   *  consumer rows, the purge's name lists, the central credentials list and the Extensions form
   *  (orchestrator/pluginConfig.ts, docs/extensions.md §2).
   *
   *  Supersedes the four arrays below. A package should declare one or the other, never both: two
   *  formats at once is exactly the drift the registry exists to prevent. */
  config?: readonly PluginConfigEntry[];
  /** The older format, kept working while `config` is rolled out. `credentialNames` etc. name only
   *  the package's own values; a name it merely reads belongs in `consumes`. */
  settingKeys?: readonly string[];
  credentialNames?: readonly string[];
  userCredentialNames?: readonly string[];
  userIntegrationSettingKeys?: readonly string[];
  /** Names declared by *another* package that this one resolves — `ntfy_topic` for `temporal` and
   *  `seqta`, which do not own it but cannot work without it. A consumer row is written for each,
   *  so purging the owner keeps the value while this package is installed and enabled
   *  (db/migrations/0125_key_consumers.sql, docs/extensions.md §3).
   *
   *  This is not a permission: resolving a shared secret is already open to any package. It is a
   *  dependency declaration, and `verify-plugin-config.mjs` checks it against the code, because an
   *  undeclared read is invisible to the purge. */
  consumes?: readonly KeyConsumer[];

  // --- modularity metadata (docs/modularity.md §3). All optional; omitting them keeps a package's
  // current behaviour, which is why the 24 existing packages needed no edit. ---

  /** Package version. Used by the admin plugin list and, once recorded per database, to refuse a
   *  build older than the data it would read. */
  version?: string;
  /** The `PluginInfo` contract this package was written against. A host that has moved on refuses
   *  a package whose declared apiVersion it does not implement, with a message naming the field,
   *  rather than failing later on a missing property. */
  apiVersion?: string;
  /** Whether Settings offers a checkbox. Defaults FALSE, deliberately: a package appears in the
   *  list only when its author says the choice is meaningful. Core capabilities that still live in
   *  plugins/ (lists, checklists, calendar, documents) therefore stay absent from the UI until
   *  their code moves, without any package sprouting a control nobody would operate. */
  checkbox?: boolean;
  /** Enabled when no explicit `plugin_state` row exists. Defaults false, so a new add-on is opt-in.
   *  An existing deployment is seeded to enabled at boot by bootstrap/pluginState.ts, which is what
   *  keeps the deploy that introduces the switch from silently removing anything. */
  enabledByDefault?: boolean;
  /** Manifest ids this package cannot run without. The Settings checkbox is refused, with the
   *  reason shown, while a dependency is disabled. */
  requires?: readonly string[];
  /** What re-enabling recovers, and how. `none` is the default because anything with a side effect
   *  should have to opt in. See docs/modularity.md §7. */
  syncOnEnable?: 'full' | 'cursor' | 'window' | 'backfill' | 'none';
  /** What a purge should remove. Recorded into `plugin_assets` at load so it survives the package
   *  being deleted — see orchestrator/assetRegistry.ts and docs/modularity.md §11. */
  purge?: PluginPurgeDeclaration;
  /** Which surfaces of the app this package actually contributes. Recorded rather than inferred:
   *  `tools` is a claim and the live registry is the fact, so the admin list shows the disagreement
   *  rather than trusting either alone. */
  surfaces?: {
    tools?: boolean;
    jobs?: { disposable: boolean };
    routeFamilies?: readonly string[];
    views?: ReadonlyArray<{ type: string; sections?: readonly string[] }>;
  };
}

/** The registry-name fields of PluginInfo, kept as one list so isPluginInfo's validation and
 *  loadPlugins' registration cannot drift apart. */
const KEY_NAME_FIELDS = [
  'settingKeys',
  'credentialNames',
  'userCredentialNames',
  'userIntegrationSettingKeys',
] as const;

const KEY_CONSUMER_KINDS = new Set(['setting', 'credential', 'user_credential', 'user_integration_setting']);

function isKeyConsumerArray(value: unknown): value is KeyConsumer[] {
  if (!Array.isArray(value)) return false;
  return value.every((entry) => {
    if (typeof entry !== 'object' || entry === null) return false;
    const v = entry as Record<string, unknown>;
    return typeof v.name === 'string' && typeof v.kind === 'string' && KEY_CONSUMER_KINDS.has(v.kind);
  });
}

/** Every field PluginInfo may carry. Validation is strict about this list on purpose: the loader
 *  used to ignore unknown fields, which made adding one safe but also made a typo invisible — a
 *  misspelled `enabledByDefualt` would be silently dropped and the checkbox would appear not to
 *  work. A manifest is small and closed, so an unknown key is a warning naming it. */
const KNOWN_INFO_FIELDS = new Set<string>([
  'id',
  'name',
  'description',
  'capabilitySummary',
  'version',
  'apiVersion',
  'checkbox',
  'enabledByDefault',
  'requires',
  'syncOnEnable',
  'surfaces',
  'purge',
  'consumes',
  'config',
  ...KEY_NAME_FIELDS,
]);

const SYNC_ON_ENABLE_VALUES = new Set(['full', 'cursor', 'window', 'backfill', 'none']);

/**
 * The `PluginInfo` contract this host implements. A package declares the contract it was written
 * against on `info.apiVersion`; a mismatch is refused at load with a message naming the field,
 * because the alternative is a package silently missing a property and failing later on a request
 * nobody can trace back to a version.
 *
 * Bump this when a field a package could rely on changes meaning or disappears. Adding an optional
 * field does NOT bump it — that is why the manifest rollout needed no version change for the 24
 * existing packages.
 */
export const HOST_PLUGIN_API_VERSION = '1';

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isSurfaces(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.tools !== undefined && typeof v.tools !== 'boolean') return false;
  if (v.jobs !== undefined) {
    if (typeof v.jobs !== 'object' || v.jobs === null) return false;
    const jobs = v.jobs as Record<string, unknown>;
    if (typeof jobs.disposable !== 'boolean') return false;
  }
  if (v.routeFamilies !== undefined && !isStringArray(v.routeFamilies)) return false;
  if (v.views !== undefined) {
    if (!Array.isArray(v.views)) return false;
    for (const entry of v.views) {
      if (typeof entry !== 'object' || entry === null) return false;
      const view = entry as Record<string, unknown>;
      if (typeof view.type !== 'string') return false;
      if (view.sections !== undefined && !isStringArray(view.sections)) return false;
    }
  }
  return true;
}

interface PluginModule {
  info?: unknown;
  registerTools?: unknown;
  startBackgroundJobs?: unknown;
  registerRoutes?: unknown;
  registerProjectionSources?: unknown;
}

function isPluginInfo(value: unknown): value is PluginInfo {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    /^[a-z0-9_-]+$/.test(v.id) &&
    typeof v.name === 'string' &&
    typeof v.description === 'string' &&
    (v.capabilitySummary === undefined || typeof v.capabilitySummary === 'string') &&
    (v.version === undefined || typeof v.version === 'string') &&
    (v.apiVersion === undefined || typeof v.apiVersion === 'string') &&
    (v.checkbox === undefined || typeof v.checkbox === 'boolean') &&
    (v.enabledByDefault === undefined || typeof v.enabledByDefault === 'boolean') &&
    (v.requires === undefined || isStringArray(v.requires)) &&
    (v.syncOnEnable === undefined ||
      (typeof v.syncOnEnable === 'string' && SYNC_ON_ENABLE_VALUES.has(v.syncOnEnable))) &&
    (v.surfaces === undefined || isSurfaces(v.surfaces)) &&
    (v.consumes === undefined || isKeyConsumerArray(v.consumes)) &&
    (v.config === undefined || Array.isArray(v.config)) &&
    KEY_NAME_FIELDS.every((field) => v[field] === undefined || isStringArray(v[field]))
  );
}

/** Unknown keys, for the warning. Returned rather than logged so the caller can attribute them to
 *  the package directory it is about to skip. */
function unknownInfoFields(value: unknown): string[] {
  if (typeof value !== 'object' || value === null) return [];
  return Object.keys(value as Record<string, unknown>).filter((key) => !KNOWN_INFO_FIELDS.has(key));
}

/** What a purge should remove, from the declaration plus the manifest's own extras.
 *
 *  `config` implies the four name lists: a name added to `config` and forgotten in `purge` would
 *  outlive its package forever, because the purge is the only thing that deletes a value. The
 *  manifest's lists are unioned in rather than replaced — a name the package *used* to own and no
 *  longer declares (`notion_owner_user_id`) is exactly the row whose correct outcome is deletion.
 */
function mergePurgeDeclaration(info: PluginInfo): PluginPurgeDeclaration | undefined {
  const derived = derivePurgeNames(info.config);
  const hasDerived =
    derived.settingKeys.length > 0 ||
    derived.credentialNames.length > 0 ||
    derived.userCredentialNames.length > 0 ||
    derived.userIntegrationSettingKeys.length > 0;

  if (!hasDerived) return info.purge;

  const union = (a: readonly string[] | undefined, b: readonly string[]): string[] => [
    ...new Set([...(a ?? []), ...b]),
  ];

  return {
    ...(info.purge ?? {}),
    settings: union(info.purge?.settings, derived.settingKeys),
    credentials: union(info.purge?.credentials, derived.credentialNames),
    userCredentials: union(info.purge?.userCredentials, derived.userCredentialNames),
    userIntegrationSettings: union(
      info.purge?.userIntegrationSettings,
      derived.userIntegrationSettingKeys,
    ),
  };
}

function resolveEntryPoint(pluginDir: string): string | undefined {  const pkgPath = join(pluginDir, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { main?: unknown };
      if (typeof pkg.main === 'string') return join(pluginDir, pkg.main);
    } catch (err) {
      log.warn(`plugin at ${pluginDir} has an unreadable package.json, falling back to dist/index.js`, err);
    }
  }
  const defaultEntry = join(pluginDir, 'dist', 'index.js');
  return existsSync(defaultEntry) ? defaultEntry : undefined;
}

export interface LoadPluginsOptions {
  /** Defaults true (real runtime behavior, index.ts's only call site). Set false to load plugins
   *  and register their tools without awaiting startBackgroundJobs at all — for a test that only
   *  cares about the loader/registerTools contract (verify-server.mjs's Part 1) and would
   *  otherwise leave real setInterval-based pollers (temporal, calendar) running against a fake
   *  DB pool that can't answer their queries, for the rest of the process's life. */
  startBackgroundJobs?: boolean;
  /** Manifest ids the loader must not activate. A disabled package is still imported — safe
   *  because every entry is import-time-IO-free — and still registers its setting/credential
   *  names, so a credential set before the disable stays valid and re-enabling needs no ordering.
   *  Only `registerTools` and `startBackgroundJobs` are skipped. */
  disabled?: ReadonlySet<string>;
  /** Manifest ids refused because this database has been used by a newer build of them. Reported
   *  through the same `error` field a failed import uses, so the admin list can show why a package
   *  that exists on disk contributes nothing. See bootstrap/pluginVersion.ts. */
  refused?: ReadonlyMap<string, string>;
  /** Called once per package the loader saw, whether it registered anything or not. This is what
   *  the admin plugin list is built from: it needs to describe packages that contributed zero
   *  tools (no credential configured) and packages that are disabled, neither of which appears in
   *  the returned tool array. */
  onDiscovered?: (plugin: DiscoveredPlugin) => void;
  /** Called with each package's stop function, when its startBackgroundJobs returned one. The
   *  composition root collects these so a shutdown can stop the timers deterministically instead
   *  of relying on process exit. */
  registerStop?: (pluginId: string, stop: () => void) => void;
  /** Called with each package's route family, when its registerRoutes returned any. Routes are
   *  collected rather than mounted here: the HTTP server is composed once, after every package has
   *  had its say, so a package cannot reorder another's routes. */
  registerRoutes?: (family: PluginRouteFamily) => void;
  /** Called with each projection source an enabled package contributes, through its optional
   *  `registerProjectionSources` export. Core composes these after its own (io/projectionSources.ts),
   *  so a package cannot reorder core's sources and a disabled package's source never runs. */
  registerProjectionSources?: (source: ProjectionSource) => void;
}

/** One package as the loader found it. `error` is set when the package could not be loaded at all,
 *  which is the case the admin list has to be able to show rather than silently omit. */
export interface DiscoveredPlugin {
  info: PluginInfo;
  /** The directory name, which may differ from `info.id` (the old `plugins/irc` package
   *  declared `library`; nothing shipped does today, but the loader still tolerates it). */
  directory: string;
  disabled: boolean;
  toolNames: string[];
  /** Undefined when the package exports no startBackgroundJobs. */
  hasJobs: boolean;
  error?: string;
}

export interface PluginDefaults {
  id: string;
  /** Declared `info.version`. Needed by the downgrade check, which compares it against the newest
   *  version this database has been used by. */
  version?: string;
  enabledByDefault?: boolean;
  /** Whether Settings offers a switch. A package without one is core by intent and must always
   *  load — see bootstrap/pluginState.ts's resolveDisabled. */
  checkbox?: boolean;
}

/**
 * Read every package's `info` without registering anything. Used by the composition root before
 * loading, because the enablement decision has to be made from the table + each package's own
 * default, and the default lives in a manifest only the loader can read.
 *
 * Cheap despite looking like a double import: Node caches module instances, so the `import()` in
 * `loadPlugins` immediately afterwards resolves from cache. Packages that fail to import are
 * skipped here and reported properly by the real load, which is the pass that owns error reporting.
 */
export async function scanPluginInfos(pluginsDir: PluginRoots): Promise<PluginDefaults[]> {
  const found: PluginDefaults[] = [];
  for (const pluginDir of pluginDirectories(pluginsDir).dirs) {
    try {
      const entryPoint = resolveEntryPoint(pluginDir);
      if (!entryPoint) continue;
      const mod = (await import(pathToFileURL(entryPoint).href)) as PluginModule;
      if (!isPluginInfo(mod.info)) continue;

      // Same refusal loadPlugins applies, so an incompatible package is never seeded as installed
      // and never appears in the enablement decision. Reported once here; loadPlugins reports it
      // again with the full context, because the two passes are independent.
      if (mod.info.apiVersion !== undefined && mod.info.apiVersion !== HOST_PLUGIN_API_VERSION) {
        log.error(
          `plugin "${mod.info.id}" declares apiVersion '${mod.info.apiVersion}', host implements ` +
            `'${HOST_PLUGIN_API_VERSION}' — it will be refused`,
        );
        continue;
      }

      // Version is not required to load — a package without one still works — but the admin list
      // reports it, and an absent version makes "is this the build I think it is?" unanswerable.
      if (mod.info.version === undefined) {
        log.warn(`plugin "${mod.info.id}" declares no version — it will show as unversioned in Settings`);
      }

      found.push({
        id: mod.info.id,
        ...(mod.info.version === undefined ? {} : { version: mod.info.version }),
        ...(mod.info.enabledByDefault === undefined ? {} : { enabledByDefault: mod.info.enabledByDefault }),
        ...(mod.info.checkbox === undefined ? {} : { checkbox: mod.info.checkbox }),
      });
    } catch {
      // Reported by loadPlugins, which owns the failure narrative. A package that cannot be read
      // here simply contributes no default.
    }
  }
  return found;
}

export async function loadPlugins(
  pluginsDir: PluginRoots,
  host: PluginHostDeps,
  options: LoadPluginsOptions = {},
): Promise<RegisteredTool[]> {
  const {
    startBackgroundJobs = true,
    disabled = new Set<string>(),
    refused,
    onDiscovered,
    registerStop,
    registerRoutes,
    registerProjectionSources,
  } = options;
  const { dirs, missing, duplicates } = pluginDirectories(pluginsDir);
  if (dirs.length === 0) {
    log.warn(
      `no plugin directories found, nothing to load: ${missing.join(', ') || '(roots exist but are empty)'}`,
    );
    return [];
  }
  for (const root of missing) log.warn(`plugin root does not exist, skipping: ${root}`);
  for (const dir of duplicates) {
    log.warn(`plugin directory name already supplied by an earlier root, skipping: ${dir}`);
  }

  const report = (plugin: DiscoveredPlugin): void => {
    try {
      onDiscovered?.(plugin);
    } catch (err) {
      log.warn(`plugin discovery callback threw for "${plugin.info.id}" (loading continues)`, err);
    }
  };

  const tools: RegisteredTool[] = [];

  for (const pluginDir of dirs) {
    const directory = basename(pluginDir);
    try {
      const entryPoint = resolveEntryPoint(pluginDir);
      if (!entryPoint) {
        log.warn(`skipping plugin directory with no resolvable entry point: ${pluginDir}`);
        continue;
      }

      const mod = (await import(pathToFileURL(entryPoint).href)) as PluginModule;

      if (!isPluginInfo(mod.info)) {
        log.warn(`skipping plugin at ${pluginDir}: missing or invalid "info" export`);
        continue;
      }

      // A misspelled key used to be silently ignored. Warn so "the checkbox does nothing" is
      // traceable to a typo rather than to the loader.
      const unknown = unknownInfoFields(mod.info);
      if (unknown.length > 0) {
        log.warn(
          `plugin "${mod.info.id}" declares unknown info field(s): ${unknown.join(', ')} — ignored (typo?)`,
        );
      }

      // A malformed `config` declaration is a warning, not a skip: the rest of the package is fine,
      // and the names it derives still register where they parse. Reported here so the author sees
      // it at load rather than discovering it as an FK error on a write.
      if (mod.info.config) {
        const problems = validateConfig(mod.info.config);
        for (const problem of problems) {
          log.warn(`plugin "${mod.info.id}" config: ${problem}`);
        }
      }
      if (mod.info.config && (mod.info.settingKeys || mod.info.credentialNames || mod.info.userCredentialNames || mod.info.userIntegrationSettingKeys)) {
        log.warn(
          `plugin "${mod.info.id}" declares both "config" and one of the legacy name arrays — the arrays are ignored. ` +
            'Move every name into "config" (docs/extensions.md §2).',
        );
      }

      // A package written against a different PluginInfo contract is refused here, before anything
      // is registered. An absent apiVersion means "written before versioning existed", which is the
      // only value that can be treated as compatible without guessing.
      const declaredApi = mod.info.apiVersion;
      if (declaredApi !== undefined && declaredApi !== HOST_PLUGIN_API_VERSION) {
        const message =
          `apiVersion '${declaredApi}' is not supported by this host (implements '${HOST_PLUGIN_API_VERSION}')`;
        log.error(`skipping plugin "${mod.info.id}" at ${pluginDir}: ${message}`);
        report({
          info: mod.info,
          directory,
          disabled: false,
          toolNames: [],
          hasJobs: false,
          error: message,
        });
        continue;
      }

      // A downgrade refusal is checked before anything else about this package matters: the code
      // is known to be older than the data it would read, so registering its tools would be
      // registering something that must not run.
      const refusal = refused?.get(mod.info.id);
      if (refusal !== undefined) {
        log.error(`skipping plugin "${mod.info.id}" at ${pluginDir}: ${refusal}`);
        report({
          info: mod.info,
          directory,
          disabled: false,
          toolNames: [],
          hasJobs: false,
          error: refusal,
        });
        continue;
      }

      const isDisabled = disabled.has(mod.info.id);
      const hasJobs = typeof mod.startBackgroundJobs === 'function';

      if (typeof mod.registerTools !== 'function') {
        log.warn(`skipping plugin "${mod.info.id}": missing "registerTools" export`);
        report({ info: mod.info, directory, disabled: isDisabled, toolNames: [], hasJobs, error: 'missing registerTools export' });
        continue;
      }

      // The package's own view of the host's dependencies: the same stores, but with the cipher
      // replaced by a capability bound to this package's id and declaration. Built here rather than
      // once outside the loop, because the binding is per package — that is the whole point of
      // pluginSecrets.ts.
      const declaredKeys = new Set<string>([
        ...(mod.info.config ?? []).map((entry) => entry.key),
        ...(mod.info.consumes ?? []).map((entry) => entry.name),
        ...(mod.info.settingKeys ?? []),
        ...(mod.info.credentialNames ?? []),
        ...(mod.info.userCredentialNames ?? []),
        ...(mod.info.userIntegrationSettingKeys ?? []),
      ]);
      const deps: PluginDeps = {
        // Destructure the two host-only things OUT of the spread rather than spreading the host and
        // then spreading a cipher-less copy: a second spread cannot remove a key the first one added,
        // which made this decorative the first time it was written — a probe plugin could still see
        // `deps.cipher`. This shape cannot: `packageVisible` never had the key.
        ...(() => {
          const {
            cipher: _hostCipher,
            readUserCredential: _hostRead,
            credentials: _hostCredentials,
            ...packageVisible
          } = host;
          void _hostCipher;
          void _hostRead;
          void _hostCredentials;
          return packageVisible;
        })(),
        secrets: createPluginSecrets({
          pluginId: mod.info.id,
          declared: declaredKeys,
          deps: {
            cipher: host.cipher,
            credentials: host.credentials,
            readUserCredential: host.readUserCredential,
          },
        }),
      };

      // Register any setting/credential names the plugin owns BEFORE its tools can use them. The
      // FK on orchestrator_settings/provider_credentials/user_credentials/user_integration_settings
      // (db/migrations/0113_key_registry.sql) rejects an unregistered name, so this has to land
      // first. A failure only logs — the plugin's tools still load, and its first write fails with
      // an FK error that names the missing key, which is more useful than refusing to boot.
      //
      // Runs for a DISABLED plugin too, deliberately: the names are what already-stored values
      // reference, and skipping this would turn a set credential into an FK violation the first
      // time anything touched it.
      //
      // The names come from one declaration (`config`) when a package has one, and from the older
      // four arrays when it does not — never both. Two formats at once is the drift the registry
      // exists to prevent, so a package mid-migration would be the bug (docs/extensions.md §2).
      const declaredNames = mod.info.config
        ? deriveKeyNames(mod.info.config)
        : {
            ...(mod.info.settingKeys ? { settingKeys: mod.info.settingKeys } : {}),
            ...(mod.info.credentialNames ? { credentialNames: mod.info.credentialNames } : {}),
            ...(mod.info.userCredentialNames ? { userCredentialNames: mod.info.userCredentialNames } : {}),
            ...(mod.info.userIntegrationSettingKeys
              ? { userIntegrationSettingKeys: mod.info.userIntegrationSettingKeys }
              : {}),
          };
      await registerPluginKeys(host.db, mod.info.id, {
        ...declaredNames,
        ...(mod.info.consumes ? { consumes: mod.info.consumes } : {}),
      });

      // Purge assets are registered for a DISABLED package too, for the same reason its key names are:
      // disabling keeps the data, and the manifest of what that data is has to stay accurate so a
      // later purge works. Registration happens before the disable branch.
      //
      // The non-table names a declaration already implies are merged in rather than repeated in the
      // manifest: a name added to `config` and forgotten in `purge` would outlive its package
      // forever, because the purge is the only thing that deletes a value. Anything the manifest says
      // beyond that is kept — a name the package *used* to own and no longer declares is exactly the
      // row whose correct outcome is deletion (`notion_owner_user_id`).
      await registerPluginAssets(host.db, mod.info.id, mergePurgeDeclaration(mod.info));

      if (isDisabled) {
        log.info(`plugin "${mod.info.id}" is disabled — tools and background jobs not started`);
        report({ info: mod.info, directory, disabled: true, toolNames: [], hasJobs });
        continue;
      }

      // The plugin's own `info` is the domain metadata toolDiscovery/toolCapabilities group and
      // describe. Attached here, once, rather than repeated in every plugin's tool constructors;
      // a tool that already set its own domain (a core tool) keeps it.
      const domain = {
        id: mod.info.id,
        name: mod.info.name,
        description: mod.info.description,
        ...(mod.info.capabilitySummary ? { capabilitySummary: mod.info.capabilitySummary } : {}),
      };
      const pluginTools = ((await mod.registerTools(deps)) as RegisteredTool[]).map((tool) =>
        tool.domain ? tool : { ...tool, domain },
      );
      log.info(`loaded plugin "${mod.info.id}" (${pluginTools.length} tool(s))`);
      tools.push(...pluginTools);
      report({
        info: mod.info,
        directory,
        disabled: false,
        toolNames: pluginTools.map((tool) => tool.definition.name),
        hasJobs,
      });

      // Routes, for an ENABLED package only. A disabled package's routes must not answer: that is
      // the whole point of the checkbox, and it is the difference between "the tab is hidden" and
      // "the capability is gone".
      if (typeof mod.registerRoutes === 'function') {
        try {
          const routes = (await (mod.registerRoutes as (deps: PluginDeps) => Promise<Route[]>)(deps)) ?? [];
          if (routes.length > 0) {
            const declared = mod.info.surfaces?.routeFamilies ?? [];
            const family: PluginRouteFamily = {
              pluginId: mod.info.id,
              families: declared,
              routes,
            };
            registerRoutes?.(family);
            log.info(`registered ${routes.length} route(s) for plugin "${mod.info.id}"`);

            // The manifest and the truth are checked here rather than trusted. A package that
            // declares a family and registers no route for it is a package whose routes were left
            // in core, which is exactly the half-state this seam exists to avoid.
            if (declared.length === 0) {
              log.warn(
                `plugin "${mod.info.id}" registers ${routes.length} route(s) but declares no ` +
                  'surfaces.routeFamilies — the admin list will report it as having no routes',
              );
            }
          }
        } catch (err) {
          log.error(`plugin "${mod.info.id}" threw registering its routes (its tools still loaded fine)`, err);
        }
      }

      // Projection sources, for an ENABLED package only, on the same reasoning as routes: a
      // disabled package's source must not run, and the event spine composes what was registered.
      if (typeof mod.registerProjectionSources === 'function') {
        try {
          const sources =
            ((await (mod.registerProjectionSources as (deps: PluginDeps) => Promise<ProjectionSource[]>)(deps)) ?? []);
          for (const source of sources) registerProjectionSources?.(source);
          if (sources.length > 0) {
            log.info(
              `registered ${sources.length} projection source(s) for plugin "${mod.info.id}"`,
            );
          }
        } catch (err) {
          log.error(
            `plugin "${mod.info.id}" threw registering its projection sources (its tools still loaded fine)`,
            err,
          );
        }
      }

      if (startBackgroundJobs && hasJobs) {
        try {
          // A package may return a stop function. Optional, so existing `Promise<void>`
          // implementations keep working — but a package that owns a timer should return one, or
          // "disabled" only means "not restarted" rather than "stopped".
          const stop = await (mod.startBackgroundJobs as (deps: PluginDeps) => Promise<unknown>)(deps);
          if (typeof stop === 'function') {
            const handle = stop as () => void;
            registerStop?.(mod.info.id, handle);
          } else {
            // Live enable/disable stops a package by calling this. Without it, turning the add-on
            // off only keeps its jobs from being started next time, which is not the same promise.
            log.warn(
              `plugin "${mod.info.id}" started background jobs but returned no stop function — ` +
                'disabling it will not stop those jobs until the next process restart',
            );
          }
          log.info(`started background jobs for plugin "${mod.info.id}"`);
        } catch (err) {
          log.error(`plugin "${mod.info.id}" threw starting its background jobs (its tools still loaded fine)`, err);
        }
      }
    } catch (err) {
      log.error(`failed to load plugin at ${pluginDir}`, err);
      report({
        info: { id: directory, name: directory, description: '' },
        directory,
        disabled: false,
        toolNames: [],
        hasJobs: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return tools;
}

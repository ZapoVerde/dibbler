/**
 * @file orchestrator/src/bootstrap/modelRuntime.ts
 * @stamp 2026-11-10
 * @architectural-role Orchestrator — resolves persisted credentials into the live LLM/vision runtime
 * @description
 * The fourth startup phase. It reads the legacy profile JSON only to seed an empty registry, resolves
 * the provider keys through provider_credentials, fails closed for the three keys that shipped at
 * first deploy, then constructs the live LLM façade every consumer shares (principles §14). The
 * façade resolves its connection and key per call, so a credential rotation applies without a
 * restart; the boot row is used only to fail early when nothing is active.
 * Named connection stores, the python sidecar probe, the vision/chat image stores and the embedding
 * space runtime are created here in the original composition-root order. The vision family is
 * constructed before its catalog because the catalog lists models through a row of it.
 *
 * Order is behaviour and is preserved exactly: the python probe runs before the registry seed so a
 * configured-but-unreachable sandbox is reported first; the seed block runs before resolveActive()
 * so an empty registry is one explicit failure; the gated provider is built before the legacy vision
 * selection migration, which may itself consult it. Embeddings are an optional acceleration, so the
 * space runtime is constructed without reading a provider credential; the first embed builds one,
 * and the seeded space is reconciled with this deployment's env once (io/embeddingSpaces/).
 *
 * createVisionModelResolver is exported rather than baked into the context because both core tools
 * and the HTTP server construct a resolver with the same three dependencies, just as they did before.
 *
 * @api-declaration
 * createModelRuntime(persistence) — the LLM/vision/image/grounding connection stores, gated
 * provider, vision catalog/image stores, python client/availability, artifacts and the lazy
 * embedding provider.
 * createVisionModelResolver(deps) — resolves "<vision-connection-id>:<model>" to a gated provider.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads/writes, credential decryption, python probe, env)
 *     state_ownership: [vision catalog cache, gated LlmProvider, connection and image stores]
 *     external_io:     [Postgres, provider credentials, python sandbox probe]
 */

import { randomUUID } from 'node:crypto';
import { log } from '../io/logger.js';
import { createLlmProviderForProfile } from '../io/llm/index.js';
import { createGatedLlmProvider } from '../io/llm/llmGate.js';
import { createLiveLlmProvider } from '../io/llm/liveProvider.js';
import { parseLlmProfiles } from '../io/llm/profiles.js';
import { createEmbeddingSpaceService, reconcileLegacySpaceFromEnv, type EmbeddingSpaceService } from '../io/embeddingSpaces/index.js';
import { createImageStore } from '../io/vision/imageStore.js';
import { parseVisionModelId } from '../io/vision/visionConfig.js';
import { createVisionCatalog } from '../io/vision/visionModels.js';
import { migrateLegacyVisionSelection } from '../io/vision/legacySelection.js';
import { parseVisionCapableProfiles } from '../server/adminServer.js';
import { createLlmConnectionStore } from '../io/llmConnections/store.js';
import { seedLlmConnectionsFromProfiles } from '../io/llmConnections/seed.js';
import type { LlmConnectionProfile } from '../io/llmConnections/types.js';
import { createImageConnectionStore } from '../io/imageConnections/store.js';
import { createGroundingConnectionStore } from '../io/groundingConnections/store.js';
import { createVisionConnectionStore } from '../io/visionConnections/store.js';
import { adoptLegacyVisionPointers } from '../io/visionConnections/legacyAdoption.js';
import { createArtifactStore } from '../io/analysis/artifactStore.js';
import { createPythonSandboxClient } from '../io/analysis/pythonSandboxClient.js';
import type { PersistenceContext } from './persistence.js';

export interface ModelRuntime {
  llm: ReturnType<typeof createGatedLlmProvider>;
  activeConnection: LlmConnectionProfile;
  llmConnections: ReturnType<typeof createLlmConnectionStore>;
  imageConnections: ReturnType<typeof createImageConnectionStore>;
  groundingConnections: ReturnType<typeof createGroundingConnectionStore>;
  visionConnections: ReturnType<typeof createVisionConnectionStore>;
  artifacts: ReturnType<typeof createArtifactStore>;
  pythonSandbox: ReturnType<typeof createPythonSandboxClient>;
  pythonAvailable: boolean;
  visionCatalog: ReturnType<typeof createVisionCatalog>;
  visionStore: ReturnType<typeof createImageStore>;
  visionImageDir: string;
  chatImageStore: ReturnType<typeof createImageStore>;
  chatImageDir: string;
  /** Generated living-backdrop images; a `themes` subtree of the chat-image volume, deliberately
   *  outside the 30-day chat-photo pruner because a theme is reused by its chat. */
  chatThemeStore: ReturnType<typeof createImageStore>;
  chatThemeDir: string;
  /**
   * The embedding-space runtime. It reads `embedding_spaces` on every call, so activating a space
   * is a pointer change rather than a restart, and it builds each provider lazily from that row's
   * credential. Kept under both names for the two audiences: `embeddings` is the tool-facing seam
   * (query/write vectors), `embeddingSpaces` is the admin/transfer surface.
   */
  embeddings: EmbeddingSpaceService;
  embeddingSpaces: EmbeddingSpaceService;
}

/** A per-request provider for the chosen vision connection and model. Gated like any other
 *  runtime-built provider (principles.md §14), so its spend lands in llm_calls alongside chat's.
 *
 *  The model comes from the id, NOT from the connection's configured model. Reading it off the
 *  connection was a real bug in the pre-registry shape: the id was "<connection>:<model>" but only
 *  the connection half was used, so choosing any model other than the connection's own ran the
 *  configured one instead.
 *
 *  The left half is a vision_connections id now, not a chat connection's. That is the point of the
 *  family: the same stored pointer shape resolves against readers, so a row's chat purpose never
 *  decides what an image costs or which key pays for it. A store that cannot resolve the id fails
 *  with the id in the message rather than silently reading through something else. */
export function createVisionModelResolver(deps: {
  visionConnections: ReturnType<typeof createVisionConnectionStore>;
  db: PersistenceContext['db'];
  settings: PersistenceContext['settings'];
}) {
  return async (modelId: string) => {
    const parsed = parseVisionModelId(modelId);
    if (!parsed) throw new Error(`vision model "${modelId}" does not name a "<connection-id>:<model>" pair this install has`);
    const connection = await deps.visionConnections.resolveById(parsed.connectionId);
    if (!connection) throw new Error(`vision model "${modelId}" names a vision connection this install no longer has — pick one in Settings → Connections → Vision`);
    return createGatedLlmProvider(
      createLlmProviderForProfile({ ...connection, model: parsed.model }),
      deps.db,
      deps.settings,
    );
  };
}

export async function createModelRuntime(persistence: PersistenceContext): Promise<ModelRuntime> {
  const { db, cipher, credentials, settings } = persistence;

  const rawProfilesJson = process.env.DIBBLER_LLM_PROFILES;
  const legacyProfiles = rawProfilesJson ? parseLlmProfiles(rawProfilesJson) : {};
  const [deepseekKey, openrouterKey, opendesignKey, opencodeGoKey] = await Promise.all([
    credentials.resolve('deepseek_api_key', legacyProfiles.deepseek?.apiKey),
    credentials.resolve('openrouter_api_key', legacyProfiles.openrouter?.apiKey),
    credentials.resolve('opendesign_api_key', legacyProfiles.opendesign?.apiKey),
    credentials.resolve('opencode_go_api_key', legacyProfiles['opencode-go']?.apiKey),
  ]);

  // Fail closed explicitly for the LLM keys — validateProfile would otherwise happily accept the
  // post-cutover UNMANAGED_SENTINEL string as "a valid non-empty apiKey" and boot with a dead key
  // that only fails later, at the first real LLM call. Voyage is deliberately not in this list:
  // embeddings are an optional acceleration, resolved lazily below, and an absent key is a
  // supported state rather than a broken upgrade. An absent Notion token is likewise a legitimately
  // supported "sync disabled" state (io/notion.ts), not a failure.
  if (legacyProfiles.deepseek && !deepseekKey) {
    throw new Error('deepseek_api_key has no provider_credentials row and no usable env fallback');
  }
  if (legacyProfiles.openrouter && !openrouterKey) {
    throw new Error('openrouter_api_key has no provider_credentials row and no usable env fallback');
  }
  if (legacyProfiles.opendesign && !opendesignKey) {
    throw new Error('opendesign_api_key has no provider_credentials row and no usable env fallback');
  }
  // Deliberately NOT a boot failure, unlike the three above. Those shipped with keys seeded at
  // first deploy, so an absent row means a broken upgrade. OpenCode Go is added by an operator
  // after the fact, and its key is pasted in the Settings UI — which needs this process running.
  const missingGoKey = Boolean(legacyProfiles['opencode-go']) && !opencodeGoKey;

  // OpenCode Go routes on a stable session header and rejects requests without one. Generated once
  // per install and persisted, rather than per request: the whole point is a stable value for
  // routing and prompt caching. Non-secret, so plain settings are the right home.
  const existingSession = await settings.get('opencode_session_id');
  const opencodeSessionId = existingSession ?? randomUUID();
  if (!existingSession) await settings.set('opencode_session_id', opencodeSessionId);

  // Named connections are DB rows now (docs/principles.md §13). The env JSON survives only as
  // the one-time seed on a first boot after migration: once any row exists, the database is the
  // sole source of truth and editing .env changes nothing.
  const llmConnections = createLlmConnectionStore(db, cipher, credentials, opencodeSessionId);
  const imageConnections = createImageConnectionStore(db, cipher);
  // The fourth model-provider family: grounding rows answer a research query with a cited
  // synthesis (Gemini Interactions API + Google Search). Always constructed — an empty table just
  // means the web plugin offers no deep_research tool until a row is activated in Settings.
  const groundingConnections = createGroundingConnectionStore(db, credentials);
  // The fifth family: vision readers. Always constructed — an empty table just means the Vision
  // page has no reader to point at until a row is added in Settings → Connections → Vision.
  const visionConnections = createVisionConnectionStore(db, credentials, opencodeSessionId);
  // The IRC download store and its file root are the Books package's now. Nothing in core reads that
  // table: the store, the retention sweep and the six routes all moved with the package.
  // Python analysis (analyze_data) is optional and additive: no DIBBLER_PYTHON_SANDBOX_URL means
  // no tool, and the app boots exactly as before. The artifact store is always constructed because
  // the HTTP route that serves artifacts must exist even before a run produces one.
  const artifacts = createArtifactStore(db);
  const pythonSandbox = createPythonSandboxClient();
  // An env var only proves the URL exists. A boot-time probe is what makes the tool fail closed
  // when the sidecar is missing from the compose stack — otherwise every analyze_data call would
  // reach the model and then error on the first use.
  const pythonAvailable = pythonSandbox.configured && (await pythonSandbox.probe());
  if (pythonSandbox.configured && !pythonAvailable) {
    log.warn('python sandbox is configured but unreachable; analyze_data will not be offered');
  }
  if ((await llmConnections.list()).length === 0) {
    if (Object.keys(legacyProfiles).length === 0) {
      throw new Error('no LLM connections are configured — set DIBBLER_LLM_PROFILES once to seed the registry, then manage connections in Settings → Connections');
    }
    const visionCapableProfiles = parseVisionCapableProfiles(await settings.get('llm_vision_capable_profiles'));
    const legacyActive = (await settings.get('active_llm_profile')) ?? process.env.DIBBLER_LLM_ACTIVE_PROFILE ?? null;
    const profilesForSeed = { ...legacyProfiles };
    if (missingGoKey) delete profilesForSeed['opencode-go'];
    const seeded = await seedLlmConnectionsFromProfiles(llmConnections, profilesForSeed, legacyActive, visionCapableProfiles);
    if (missingGoKey) {
      log.warn('opencode-go profile is configured but opencode_go_api_key is not set; it was not seeded — add it in Settings once the key is saved');
    }
    if (seeded.skipped.length > 0) log.warn(`some legacy profiles could not be seeded: ${seeded.skipped.join('; ')}`);
    log.info(`seeded ${seeded.created} named LLM connection(s) from DIBBLER_LLM_PROFILES; active=${seeded.activeName ?? '(none)'}`);
  }

  const activeConnection = await llmConnections.resolveActive();
  if (!activeConnection) {
    throw new Error('no active LLM connection is configured — activate one in Settings → Connections');
  }
  // One façade shared by every consumer, per principles.md §14. It resolves the active row and
  // builds a gated provider per call, so a rotated credential (or a switched connection) applies on
  // the very next call rather than at the next process start. A chat's own per-connection override
  // still builds its own gated instance in server/chatTurnPreparation.ts, the same way.
  const llm = createLiveLlmProvider({ db, settings, llmConnections, initial: activeConnection });

  await migrateLegacyVisionSelection(settings, llmConnections);
  // Stored vision pointers were "<chat-connection-id>:<model>" before 0150. Adoption rewrites the
  // ones this family can serve onto a vision row, clears the rest, and must run before the catalog
  // below so the page's first load already names a reader it can resolve.
  await adoptLegacyVisionPointers(settings, llmConnections, visionConnections);
  // Live catalogs for the Vision page's pickers. Each connection gets its own list, fetched lazily
  // and cached — without this the page can only ever offer each connection's single configured
  // model. The catalog is read with the row's own base URL and key, so the pay-as-you-go OpenCode
  // row can offer Gemini 4 Neon even though the Go subscription does not serve it.
  const visionCatalog = createVisionCatalog({
    listModels: async (connectionId) => {
      const connection = await visionConnections.resolveById(connectionId);
      if (!connection) throw new Error(`unknown vision connection "${connectionId}"`);
      const provider = createLlmProviderForProfile(connection);
      return provider.listModels ? provider.listModels() : [{ id: connection.model }];
    },
  });
  const visionImageDir = process.env.DIBBLER_VISION_IMAGE_DIR ?? '/app/content/vision';
  const visionStore = createImageStore(visionImageDir);
  // Chat attachments are deliberately NOT under /app/content: that volume is the documents volume
  // backup.sh tars, and a chat photo is disposable working context, never part of the canonical
  // record (principles.md §1). Its own volume keeps it out of every offsite bundle by
  // construction rather than by a deletion rule someone has to remember.
  const chatImageDir = process.env.DIBBLER_CHAT_IMAGE_DIR ?? '/app/chat-images';
  const chatImageStore = createImageStore(chatImageDir);
  const chatThemeDir = `${chatImageDir}/themes`;
  const chatThemeStore = createImageStore(chatThemeDir);

  // Embeddings live in `embedding_spaces` now. The migration seeded one space for the vectors that
  // already existed; reconcile makes its provider/model match this deployment's env once, because a
  // .sql file cannot read env and the existing vectors were produced by whichever model that env
  // names. After that the row is authoritative: switching provider is a UI activation, not an env
  // edit. Construction is free — no credential is read until the first embed or transfer.
  await reconcileLegacySpaceFromEnv(db, process.env);
  const embeddings = createEmbeddingSpaceService({ db, credentials });

  return {
    llm,
    activeConnection,
    llmConnections,
    imageConnections,
    groundingConnections,
    visionConnections,
    artifacts,
    pythonSandbox,
    pythonAvailable,
    visionCatalog,
    visionStore,
    visionImageDir,
    chatImageStore,
    chatImageDir,
    chatThemeStore,
    chatThemeDir,
    embeddings,
    embeddingSpaces: embeddings,
  };
}

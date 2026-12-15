/**
 * @file orchestrator/src/server/http/deps.ts
 * @stamp 2026-11-06
 * @architectural-role Pure Function — everything the HTTP surface is given, in one place
 * @description
 * The dependency bag startHttpServer is handed and every route passes along. It is deliberately
 * one wide interface rather than a per-route union: the route families narrow their own slice
 * (SchoolRouteDeps, VisionRouteDeps, AdminRouteDeps, …) at their module boundary, which is where
 * a reader wants to see what a family may touch, while this file stays the single answer to "what
 * does a deployment have to provide?".
 *
 * HttpServerDeps structurally satisfies every narrowed slice next door, so route modules take
 * their own interface and the dispatcher passes this straight through — no adapter objects.
 *
 * Optional members are optional for one of two reasons, and the distinction matters when changing
 * one: either the feature is genuinely optional (artifacts, chat images, the durable turn lane)
 * and every route that needs it answers 503/404 instead of crashing, or a verification fixture
 * needs to construct a server without it. Both are stated on the member itself.
 *
 * @api-declaration
 * HttpServerDeps — the full dependency contract for the orchestrator's HTTP surface
 *
 * @contract
 *   assertions:
 *     purity:          pure (a type only)
 *     state_ownership: []
 *     external_io:     []
 */

import type { AccessIdentityResolver } from '../../io/accessIdentity.js';
import type { ArtifactStore } from '../../io/analysis/artifactStore.js';
import type { ChatSessionStore } from '../../io/chatSessions.js';
import type { ChatThemeStore } from '../../io/chatThemes/store.js';
import type { ChatTurnStore } from '../../io/chatTurns.js';
import type { EmbeddingRuntime, EmbeddingSpaceService } from '../../io/embeddingSpaces/types.js';
import type { OAuthStateSigner } from '../../io/oauthState.js';
import type { UserIntegrationResolver } from '../../io/userIntegrations.js';
import type { UserIntegrationSettingsStore } from '../../io/userIntegrationSettings.js';
import type { ImageConnectionStore } from '../../io/imageConnections/types.js';
import type { GroundingConnectionStore } from '../../io/groundingConnections/types.js';
import type { VisionConnectionStore } from '../../io/visionConnections/types.js';
import type { LlmConnectionStore } from '../../io/llmConnections/types.js';
import type { LlmProvider } from '../../io/llm/types.js';
import type { OrchestratorSettingsStore } from '../../io/orchestratorSettings.js';
import type { PostgresClient } from '../../io/postgres.js';
import type { ProjectionSource } from '../../io/projectionSources.js';
import type { DiscoveredPlugin } from '../../orchestrator/pluginLoader.js';
import type { PluginStateStore } from '../../bootstrap/pluginState.js';
import type { PluginVersionStore } from '../../bootstrap/pluginVersion.js';
import type { ProviderCredentialStore } from '../../io/providerCredentials.js';
import type { UserCredentialStore } from '../../io/userCredentials.js';
import type { UserGithubSettingsStore } from '../../io/userGithubSettings.js';
import type { WhatsappBridgeClient } from '../../io/whatsappBridge.js';
import type { ImageStore } from '../../io/vision/imageStore.js';
import type { VisionConnectionCatalog } from '../../io/vision/visionModels.js';
import type { TurnCoordinator } from '../../orchestrator/turnCoordinator.js';
import type { TurnLiveProjection } from '../../orchestrator/turnLiveProjection.js';
import type { ToolRegistry } from '../../orchestrator/toolRegistry.js';
import type { Route } from './routes/route.js';
import type { ApiKeyStore } from '../apiKeyStore.js';

export interface HttpServerDeps {
  llm: LlmProvider;
  db: PostgresClient;
  /** The second Postgres identity that may write users.is_admin / private_sections. Undefined when
   *  its secret is unset; the Users panel then lists and renames but cannot change a role, and the
   *  store throws a message naming the secret (db/migrations/0126, io/memberOpsDatabase.ts). */
  memberOpsDb?: PostgresClient;
  /** Only used by the archive_chat route (chatMemorySync.ts's archiveChatMemory) — the end-of-chat
   *  long-term-memory extraction needs to embed nothing itself, but chatMemorySync's shared
   *  ChatMemorySyncDeps shape expects it, same reasoning as its own module preamble. */
  embeddings: EmbeddingRuntime;
  /** The admin/transfer surface of the same runtime. Separate field so a route can plan or resume a
   *  transfer without reaching into the tool-facing query seam. */
  embeddingSpaces: EmbeddingSpaceService;
  tools: ToolRegistry;
  /** The composed route registry: every core family, then every enabled package's routes. A getter
   *  on the real deployment reads the current RuntimeGeneration, so an enable/disable swap is
   *  visible to the next request; a fixture may pass a plain array. The dispatcher walks this rather
   *  than importing a module-level array. */
  routes: readonly Route[];
  /** The composed event-spine sources: core's, then every enabled package's. Same reason as
   *  `routes` — a package's source exists only when that package loaded — and required for the
   *  same reason too: a deployment whose spine silently ran only core's sources would be a
   *  missing wiring nobody would notice. */
  projectionSources: readonly ProjectionSource[];
  apiKeys: ApiKeyStore;
  accessIdentity: AccessIdentityResolver;
  chats: ChatSessionStore;
  adminApiKey: string;
  credentials: ProviderCredentialStore;
  /** Per-user secrets (GitHub PAT), RLS-scoped — never deployment-wide like `credentials`. Backs
   *  the Settings → Integrations GitHub connect/disconnect routes. */
  userCredentials: UserCredentialStore;
  /** Per-user GitHub write preference, same RLS scope as the token — default false. */
  userGithubSettings: UserGithubSettingsStore;
  /** The workspace's single WhatsApp bridge, holding one session per member. Optional so a
   *  deployment without the bridge renders "not configured" instead of failing to boot. */
  whatsappBridge?: WhatsappBridgeClient;
  /** Shared token for both directions of the bridge conversation. Unset disables ingest. */
  whatsappBridgeToken?: string;
  settings: OrchestratorSettingsStore;
  /** Per-add-on enablement (db/migrations/0115). Read by the admin plugin list and by the runtime
   *  rebuild, which is why the tool registry reflects it. */
  pluginState: PluginStateStore;
  /** Build a candidate generation, commit the rows, swap, and restart jobs. Supplied by the
   *  composition root; absent in a fixture, where the admin write refuses rather than pretending. */
  applyPluginEnablement?: (patch: {
    enabled: string[];
    disabled: string[];
    updatedBy: string | null;
  }) => Promise<{ generation: number }>;
  /** The newest version each package has run at here (db/migrations/0117). The downgrade check
   *  reads it at boot; the admin list reads it to explain a refusal. */
  pluginVersions: PluginVersionStore;
  /** Every package the current generation loaded — including ones that contributed no tools and
   *  ones that failed. A getter on the real deployment reads the live generation; a fixture may
   *  pass a plain array. The admin list reports what happened rather than re-scanning disk. */
  plugins: readonly DiscoveredPlugin[];
  /** Resolves a member's own Gmail / Google Calendar / Notion client from their own credential.
   *  Deliberately no household fallback: another member's mailbox is never reachable. */
  userIntegrations: UserIntegrationResolver;
  /** Per-user, non-secret integration configuration (which calendar, which Notion data source). */
  userIntegrationSettings: UserIntegrationSettingsStore;
  /** Signs the OAuth `state` that carries the initiating user through Google's redirect. */
  oauthState: OAuthStateSigner;
  /** Named text connections — the selectable set for the Settings picker, per-chat overrides,
   *  vision readers, and the task-family defaults. */
  llmConnections: LlmConnectionStore;
  /** Named image-generation connections, with one active row per purpose. */
  imageConnections: ImageConnectionStore;
  /** Named grounding connections (Gemini + Google Search), one active research default. The
   *  plugin resolves the active row per call, so switching model/row needs no restart. */
  groundingConnections: GroundingConnectionStore;
  /** Named vision readers (OpenCode Go, OpenCode pay-as-you-go, Gemini, OpenRouter), one active
   *  default. The Vision page and read_image resolve their reader here, not from chat connections. */
  visionConnections: VisionConnectionStore;
  /** Python-sandbox artifacts, served by GET /v1/artifacts/:id. Optional so an existing caller
   *  (or a verification fixture) can construct the server without the analysis feature; the route
   *  then answers 404 rather than dereferencing an absent store. */
  artifacts?: ArtifactStore;
  modelName: string;
  port: number;
  /** Where this server is externally reachable from — used only to fill in the OpenAPI spec's
   *  `servers` entry (openApiToolServer.ts). Defaults to http://localhost:<port> when unset,
   *  which is fine for local verification but wrong for a real deployment behind Docker/Traefik —
   *  set this to the real reachable URL there (see .env.example). */
  publicBaseUrl?: string;
  /** Whether backup/'s R2 credentials are real (docker-compose.yml's DIBBLER_BACKUP_CONFIGURED)
   *  — surfaced on /v1/whoami so the frontend can warn when offsite backup isn't actually running
   *  rather than failing silently. Not a secret itself (principles.md §12). */
  backupConfigured: boolean;
  /** The live per-connection model catalog behind the Vision page's pickers. Injected rather than
   *  fetched here so the cache is per-process, not per-request. */
  visionCatalog: { list(connections: { connectionId: string; connectionName: string; defaultModel: string }[]): Promise<VisionConnectionCatalog[]> };
  /** Resolves the provider for a chosen entry in `visionModels`. Built by index.ts so a per-request
   *  provider still goes through the usage gate, exactly as a chat's own override does. */
  llmForVisionModel: (modelId: string) => Promise<LlmProvider>;
  /** Where ingested images are kept, so the feed can render thumbnails. Undefined disables storage
   *  (the rows still record image_path as null). */
  visionStore?: ImageStore;
  /** Where chat attachments are kept (db/migrations/0082_chat_message_images.sql). Undefined turns
   *  the whole feature off: images are still sent for the current turn but not persisted or
   *  replayed, which is the pre-2026-11-05 behavior. */
  chatImageStore?: ImageStore;
  /** The living-backdrop library and cursor (db/migrations/0130_chat_themes.sql). */
  chatThemes: ChatThemeStore;
  /** Generated theme images, a `themes` subtree of the chat-image volume. Undefined disables the
   *  image route; the picker then reports that no paint is available. */
  chatThemeStore?: ImageStore;
  /** Shown read-only on the Vision page, so it is obvious where bytes land. */
  visionImageDir: string;
  /** Durable chat turns (io/chatTurns.ts): the accepted-turn store, the workers that run them, and
   *  the replayable live buffer they publish into. Optional so the many verify fixtures (and any
   *  embedding host) that never exercise the durable route can omit them; the routes that need
   *  them answer 503 instead of crashing the process. */
  chatTurns?: ChatTurnStore;
  turnCoordinator?: TurnCoordinator;
  turnLive?: TurnLiveProjection;
}

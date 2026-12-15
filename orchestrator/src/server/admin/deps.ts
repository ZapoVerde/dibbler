/**
 * @file orchestrator/src/server/admin/deps.ts
 * @stamp 2026-11-06
 * @architectural-role Pure Function — the dependencies the admin route handlers need
 * @description
 * A narrowed view of HttpServerDeps for the /v1/admin family: the credential store, the three
 * connection registries (text, image, decision), the deployment settings store, and the vision
 * config inputs the admin vision-settings pair reads through. HttpServerDeps structurally
 * satisfies this, so httpServer.ts passes its deps straight through — the narrowing is a
 * compile-time statement of what these modules may touch, not a runtime adapter.
 *
 * @api-declaration
 * AdminRouteDeps — the dependency contract for server/admin/*.ts
 *
 * @contract
 *   assertions:
 *     purity:          pure (a type only)
 *     state_ownership: []
 *     external_io:     []
 */

import type { EmbeddingSpaceService } from '../../io/embeddingSpaces/types.js';
import type { ImageConnectionStore } from '../../io/imageConnections/types.js';
import type { GroundingConnectionStore } from '../../io/groundingConnections/types.js';
import type { VisionConnectionStore } from '../../io/visionConnections/types.js';
import type { LlmConnectionStore } from '../../io/llmConnections/types.js';
import type { LlmProvider } from '../../io/llm/types.js';
import type { OrchestratorSettingsStore } from '../../io/orchestratorSettings.js';
import type { PostgresClient } from '../../io/postgres.js';
import type { ProviderCredentialStore } from '../../io/providerCredentials.js';
import type { ImageStore } from '../../io/vision/imageStore.js';
import type { VisionConnectionCatalog } from '../../io/vision/visionModels.js';
import type { DiscoveredPlugin } from '../../orchestrator/pluginLoader.js';
import type { PluginStateStore } from '../../bootstrap/pluginState.js';
import type { PluginVersionStore } from '../../bootstrap/pluginVersion.js';

export interface AdminRouteDeps {
  db: PostgresClient;
  /** The member-ops connection: the only one that may write users.is_admin / private_sections.
   *  Optional because a deployment whose ops secret is unset still lists and renames members
   *  (db/migrations/0126_member_role_separation.sh). A role write without it throws, naming the
   *  secret to set. */
  memberOpsDb?: PostgresClient;
  /** The encrypted, write-only provider credential store (principles.md §12). */
  credentials: ProviderCredentialStore;
  /** Named text connections — the deployment chat default and every per-family override. */
  llmConnections: LlmConnectionStore;
  /** Named image-generation connections, with one active row per purpose. */
  imageConnections: ImageConnectionStore;
  /** Named grounding connections (Gemini + Google Search), one active research default. */
  groundingConnections: GroundingConnectionStore;
  /** Named vision readers (OpenCode Go, OpenCode pay-as-you-go, Gemini, OpenRouter), one active
   *  default. A reader row is name + kind + model; its key is a shared provider credential. */
  visionConnections: VisionConnectionStore;
  settings: OrchestratorSettingsStore;
  /** Embedding spaces and their resumable transfers (db/migrations/0127). */
  embeddingSpaces: EmbeddingSpaceService;
  /** Per-add-on enablement (db/migrations/0115). */
  pluginState: PluginStateStore;
  /** The composition root's build/commit/swap path. Present on a real deployment; when absent (a
   *  fixture) the route refuses the write rather than restarting or silently doing nothing. */
  applyPluginEnablement?: (patch: {
    enabled: string[];
    disabled: string[];
    updatedBy: string | null;
  }) => Promise<{ generation: number }>;
  /** The newest version each package has run at, for the downgrade check and the list's refusal
   *  message (db/migrations/0117). */
  pluginVersions: PluginVersionStore;
  /** Every package the current runtime generation saw, including the ones that contributed no tools
   *  and the ones that failed to load. The admin plugin list is built from this snapshot rather than
   *  from a fresh scan, because what a reader needs is what actually happened, not what might. */
  plugins?: readonly DiscoveredPlugin[];
  /** The member behind the admin request, when the caller is an Access identity rather than the
   *  static admin key. Recorded on `plugin_state.updated_by` so a configuration change has an
   *  author. */
  actingAdminUserId?: string | null;
  /** Where this server is externally reachable from — used to build the Google OAuth redirect
   *  URIs. Defaults to http://localhost:<port>, which is right for local verification and wrong
   *  behind Docker/Traefik, so a real deployment sets DIBBLER_PUBLIC_BASE_URL. */
  publicBaseUrl?: string;
  port: number;
  /** Vision config inputs — the admin vision-settings pair reads and writes the same config the
   *  Vision page does, through vision/visionRoutes.ts's visionConfigDeps adaptor. */
  visionCatalog: {
    list(connections: { connectionId: string; connectionName: string; defaultModel: string }[]): Promise<VisionConnectionCatalog[]>;
  };
  llmForVisionModel: (modelId: string) => Promise<LlmProvider>;
  visionStore?: ImageStore;
  visionImageDir: string;
}

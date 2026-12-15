/**
 * @file orchestrator/src/server/vision/deps.ts
 * @stamp 2026-11-30
 * @architectural-role Pure Function — the dependencies the Vision route handlers need
 * @description
 * A narrowed view of HttpServerDeps for the /v1/vision family: the named vision readers and their
 * live model catalog behind the pickers, the provider resolver the ingest route needs for a
 * per-request model, the image store the feed renders thumbnails from, and the settings/db pair
 * every read is scoped through.
 *
 * The picker options come from visionConnections, not llmConnections — a receipt reader is its own
 * family (db/migrations/0150), so a chat row's purpose, model or key never decides what reads an
 * image.
 *
 * HttpServerDeps structurally satisfies this, so httpServer.ts passes its deps straight through —
 * the narrowing states what these modules may touch, it is not a runtime adapter.
 *
 * @api-declaration
 * VisionRouteDeps — the dependency contract for server/vision/*.ts
 *
 * @contract
 *   assertions:
 *     purity:          pure (a type only)
 *     state_ownership: []
 *     external_io:     []
 */

import type { VisionConnectionStore } from '../../io/visionConnections/types.js';
import type { LlmProvider } from '../../io/llm/types.js';
import type { OrchestratorSettingsStore } from '../../io/orchestratorSettings.js';
import type { PostgresClient } from '../../io/postgres.js';
import type { ImageStore } from '../../io/vision/imageStore.js';
import type { VisionConnectionCatalog } from '../../io/vision/visionModels.js';

export interface VisionRouteDeps {
  db: PostgresClient;
  settings: OrchestratorSettingsStore;
  /** Named vision readers — the picker options and the ingest reader come from these rows. The
   *  family exists so a receipt reader is not a chat model: editing the chat connection cannot
   *  change what reads an image. */
  visionConnections: VisionConnectionStore;
  /** The live per-connection model catalog behind the Vision page's pickers. Injected rather than
   *  fetched here so the cache is per-process, not per-request. */
  visionCatalog: {
    list(connections: { connectionId: string; connectionName: string; defaultModel: string }[]): Promise<VisionConnectionCatalog[]>;
  };
  /** Resolves the provider for a chosen entry in `visionModels`. Built by index.ts so a per-request
   *  provider still goes through the usage gate. */
  llmForVisionModel: (modelId: string) => Promise<LlmProvider>;
  /** Where ingested images are kept, so the feed can render thumbnails. Undefined disables storage
   *  (the rows still record image_path as null). */
  visionStore?: ImageStore;
  /** Shown read-only on the Vision page, so it is obvious where bytes land. */
  visionImageDir: string;
}

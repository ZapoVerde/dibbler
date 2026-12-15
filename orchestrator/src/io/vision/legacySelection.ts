/**
 * @file orchestrator/src/io/vision/legacySelection.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — one-time upgrade of legacy vision model ids
 * @description
 * Before named connections moved into the database, a stored vision model id was
 * "<profile-name>:<model>". After the cutover the left half must be a stable connection UUID.
 * This rewrites either stored id once, resolving the old profile name to its translated row; an
 * id that already names a live connection is left alone, and an id that resolves to nothing is
 * cleared so the page falls back to a real default rather than showing a dead selection.
 *
 * @api-declaration migrateLegacyVisionSelection(settings, connections).
 *
 * @contract
 *   assertions:
 *     purity:          impure (settings read/write, connection lookup)
 *     state_ownership: []
 *     external_io:     [Postgres via settings/connection stores]
 */
import type { OrchestratorSettingsStore } from '../orchestratorSettings.js';
import type { LlmConnectionStore } from '../llmConnections/types.js';
import { parseVisionModelId, visionModelId } from './visionConfig.js';

async function migrated(
  settings: OrchestratorSettingsStore,
  connections: LlmConnectionStore,
  key: 'vision_model_id' | 'vision_fallback_model_id',
): Promise<void> {
  const stored = await settings.get(key);
  if (!stored) return;
  const parsed = parseVisionModelId(stored);
  if (!parsed) {
    await settings.set(key, '');
    return;
  }
  const byId = await connections.resolveById(parsed.connectionId);
  if (byId) return;
  const byName = await connections.resolveByName(parsed.connectionId);
  if (!byName) {
    await settings.set(key, '');
    return;
  }
  await settings.set(key, visionModelId({ connectionId: byName.connectionId, model: parsed.model }));
}

export async function migrateLegacyVisionSelection(
  settings: OrchestratorSettingsStore,
  connections: LlmConnectionStore,
): Promise<void> {
  await migrated(settings, connections, 'vision_model_id');
  await migrated(settings, connections, 'vision_fallback_model_id');
}

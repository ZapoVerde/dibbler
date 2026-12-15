/**
 * @file orchestrator/src/io/visionConnections/legacyAdoption.ts
 * @stamp 2026-11-30
 * @architectural-role IO Wrapper — one-time adoption of stored chat-connection pointers
 * @description
 * Before 0150, a stored vision pointer was `<llm-connection-id>:<model>`: the Vision page borrowed a
 * chat connection because there was no family of its own. Those pointers are still written the same
 * way (`<id>:<model>`), so nothing in storage breaks — what breaks is the meaning of the left half,
 * which now names a row in `vision_connections`.
 *
 * At boot, each pointer is examined once:
 *
 *   - it already names a vision row  -> left alone;
 *   - it names a chat connection      -> adopted: a vision row is created (or reused, by name) for
 *                                        that connection's provider + model, and the pointer is
 *                                        rewritten to the new id;
 *   - it names neither                -> cleared, so the page falls back to the active vision row
 *                                        rather than showing a selection that reads nothing.
 *
 * Adoption is deliberately conservative about the provider. A chat row whose kind this family does
 * not serve (anthropic, a generic openai-compatible endpoint) is *not* silently remapped to
 * something that happens to exist: its pointer is cleared and the reason logged, because guessing a
 * provider for someone's receipt reader is worse than asking them to pick one. `gemini` chat rows
 * adopt cleanly; `opencode-go` rows adopt cleanly; an `openrouter` chat row adopts as an openrouter
 * vision row with the same model string (slashes and all — only the first colon splits the id).
 *
 * The function is idempotent: after one boot every pointer either names a vision row or is empty, so
 * a second pass is a no-op. It never deletes a chat connection and never touches the prompt.
 *
 * @api-declaration adoptLegacyVisionPointers(settings, llmConnections, visionConnections).
 *
 * @contract
 *   assertions:
 *     purity:          impure (settings read/write, two connection stores)
 *     state_ownership: []
 *     external_io:     [Postgres via the settings and connection stores]
 */
import type { OrchestratorSettingsStore } from '../orchestratorSettings.js';
import type { LlmConnectionStore } from '../llmConnections/types.js';
import type { VisionConnectionKind, VisionConnectionStore } from './types.js';
import { parseVisionModelId, visionModelId } from '../vision/visionConfig.js';
import { log } from '../logger.js';

type PointerKey = 'vision_model_id' | 'vision_fallback_model_id';

/** Chat kinds this family can serve, mapped to the vision kind with the same credential and
 *  endpoint. Deliberately absent: anthropic and openai-compatible — see the preamble. */
const ADOPTABLE: Partial<Record<string, VisionConnectionKind>> = {
  'opencode-go': 'opencode-go',
  gemini: 'gemini',
  openrouter: 'openrouter',
};

async function findOrCreateVisionRow(
  visionConnections: VisionConnectionStore,
  name: string,
  kind: VisionConnectionKind,
  model: string,
): Promise<string> {
  const rows = await visionConnections.list();
  const existing = rows.find((row) => row.name === name);
  if (existing) {
    // A row that already carries this name but a different kind/model is left as the operator
    // configured it; the pointer still moves to it, because showing "Argon" where they last chose
    // "Neon" is a smaller lie than an empty picker with no explanation.
    return existing.id;
  }
  const created = await visionConnections.create({ name, kind, model });
  return created.id;
}

async function adoptOne(
  settings: OrchestratorSettingsStore,
  llmConnections: LlmConnectionStore,
  visionConnections: VisionConnectionStore,
  key: PointerKey,
): Promise<void> {
  const stored = await settings.get(key);
  if (!stored) return;
  const parsed = parseVisionModelId(stored);
  if (!parsed) {
    await settings.set(key, '');
    return;
  }
  if (await visionConnections.resolveById(parsed.connectionId)) return;

  // The stored kind is read from the redacted row list, not from resolveById().kind. A resolved
  // LlmConnectionProfile reports the *adapter* kind ('openai-compatible'), which every shared kind
  // also maps to, so using it would make 'opencode-go' and 'gemini' look unservable and clear every
  // pointer this function exists to adopt. Caught on the first real deploy.
  const chatRow = (await llmConnections.list()).find((row) => row.id === parsed.connectionId);
  if (!chatRow) {
    // Names nothing this install has at all — the old migration's case. Clear it so the page falls
    // back to the active vision row instead of a dead selection.
    await settings.set(key, '');
    return;
  }
  const visionKind = ADOPTABLE[chatRow.kind];
  if (!visionKind) {
    log.warn(
      `${key} named chat connection "${chatRow.name}" of kind "${chatRow.kind}", which vision connections do not serve; ` +
        'the vision selection was cleared — pick a reader in Settings → Connections → Vision',
    );
    await settings.set(key, '');
    return;
  }
  const visionId = await findOrCreateVisionRow(visionConnections, chatRow.name, visionKind, parsed.model);
  await settings.set(key, visionModelId({ connectionId: visionId, model: parsed.model }));
  log.info(`adopted vision ${key} from chat connection "${chatRow.name}" into vision connection ${visionId}`);
}

export async function adoptLegacyVisionPointers(
  settings: OrchestratorSettingsStore,
  llmConnections: LlmConnectionStore,
  visionConnections: VisionConnectionStore,
): Promise<void> {
  // Primary first: its pointer decides the fallback's validity when both are set to the same id,
  // and adopting it first means the fallback check below sees the final primary.
  await adoptOne(settings, llmConnections, visionConnections, 'vision_model_id');
  await adoptOne(settings, llmConnections, visionConnections, 'vision_fallback_model_id');
  const [primary, fallback] = await Promise.all([
    settings.get('vision_model_id'),
    settings.get('vision_fallback_model_id'),
  ]);
  // Two identical pointers mean "retry the same thing that just failed"; the page enforces this on
  // save, but adoption can produce it by mapping two different chat rows onto one vision row.
  if (primary && primary === fallback) {
    await settings.set('vision_fallback_model_id', '');
    log.warn('vision primary and fallback resolved to the same connection after adoption; the fallback was cleared');
  }
}

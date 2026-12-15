/**
 * @file orchestrator/src/io/vision/visionConfig.ts
 * @stamp 2026-11-30
 * @architectural-role IO Wrapper — Vision settings (prompt, model, storage dir)
 * @description
 * The Vision page's editable state. The prompt and the chosen named connection/model live in
 * orchestrator_settings so an operator can change them from the UI, with the built-in constants as
 * defaults. Reading them per call rather than at boot is deliberate: a change takes effect on the
 * next run without a restart.
 *
 * A stored model id is "<vision-connection-id>:<model>". Only the first colon separates them,
 * because model ids contain colons of their own (OpenRouter's "google/gemini-4-argon:batch").
 * Connection ids are UUIDs, so a colon can never appear in the left half.
 *
 * The left half is a `vision_connections` row since 0150, not a chat connection: a reader is its
 * own family so the workspace's chat model and its receipt reader cannot change each other. A
 * pointer written before 0150 is adopted onto a reader row at boot
 * (io/visionConnections/legacyAdoption.ts), so the stored shape never had to change.
 *
 * The prompt is a real setting and never empty: an empty prompt would strip the transcribe-only
 * instructions and turn the reader loose to guess at totals, which is the one failure this pipeline
 * exists to prevent, so a blank value is rejected rather than defaulted.
 *
 * @api-declaration DEFAULT_VISION_PROMPT, parseVisionModelId, getVisionConfig, saveVisionConfig
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads/writes orchestrator_settings)
 *     state_ownership: []
 *     external_io:     [Postgres via the settings store]
 */

import type { OrchestratorSettingsStore } from '../orchestratorSettings.js';
import { DEFAULT_VISION_PROMPT } from './readImage.js';

/** One named connection the Vision page can read through. The model is the connection's default;
 *  the live catalog can offer others, which is why the stored value is an id pair. Every option
 *  comes from a vision_connections row (server/vision/visionRoutes.ts's visionModelOptions). */
export interface VisionModelOption {
  id: string;
  connectionId: string;
  connectionName: string;
  model: string;
  /** True for the row activated as the vision default. Used only when nothing is stored yet, so a
   *  household that activated a reader is not read through a different row just because it sorts
   *  first. */
  isActive?: boolean;
}

/** Splits a stored "<connection-id>:<model>" id. Only the FIRST colon separates them, because
 *  model ids contain colons of their own. Null when either half is missing. */
export function parseVisionModelId(id: string): { connectionId: string; model: string } | null {
  const separator = id.indexOf(':');
  if (separator <= 0) return null;
  const connectionId = id.slice(0, separator);
  const model = id.slice(separator + 1);
  return model ? { connectionId, model } : null;
}

export function visionModelId(option: { connectionId: string; model: string }): string {
  return `${option.connectionId}:${option.model}`;
}

export interface VisionConfig {
  prompt: string;
  defaultPrompt: string;
  modelId: string | null;
  /** Optional second connection, tried once on a transport/quota failure — never on a flagged
   *  receipt. Null means no fallback, which is the safer default: it can't silently spend on a
   *  second provider without the operator having chosen one. */
  fallbackModelId: string | null;
  models: VisionModelOption[];
  imageDir: string;
}

export interface VisionConfigBody {
  prompt?: string;
  modelId?: string;
  /** Explicit null clears the fallback. */
  fallbackModelId?: string | null;
}

export interface VisionConfigDeps {
  settings: OrchestratorSettingsStore;
  /** Every named connection, from the same registry the Connections page edits. */
  models: VisionModelOption[];
  imageDir: string;
}

const MAX_PROMPT_CHARS = 20_000;

/** The connection half of a stored id, or null when the id is unparseable or names a connection
 *  this install doesn't have. Model names are deliberately NOT validated against a catalog here:
 *  the catalog is a live third-party list that changes without notice, so requiring membership
 *  would reject a model the page just offered moments earlier, and the honest failure for a model
 *  a connection can't serve is that connection's own error at read time. */
function knownConnection(deps: VisionConfigDeps, id: string): boolean {
  const parsed = parseVisionModelId(id);
  if (!parsed) return false;
  return deps.models.some((option) => option.connectionId === parsed.connectionId);
}

export async function getVisionConfig(deps: VisionConfigDeps): Promise<VisionConfig> {
  const prompt = (await deps.settings.get('vision_prompt')) ?? DEFAULT_VISION_PROMPT;
  const stored = await deps.settings.get('vision_model_id');
  // The default when nothing is stored is the activated row, not whatever sorts first: activating a
  // reader in Settings is a statement about which row should read, and a page that ignored it would
  // make "Set as default" look applied while images went somewhere else.
  const defaultOption = deps.models.find((option) => option.isActive) ?? deps.models[0];
  // A stored id naming a connection that has since been deleted must not leave the page pointing
  // at a dead selection; fall back to the same default, same as a fresh install.
  const modelId = stored && knownConnection(deps, stored) ? stored : defaultOption?.id ?? null;
  const storedFallback = await deps.settings.get('vision_fallback_model_id');
  const fallback = storedFallback && knownConnection(deps, storedFallback) ? storedFallback : null;
  return {
    prompt,
    defaultPrompt: DEFAULT_VISION_PROMPT,
    modelId,
    fallbackModelId: fallback,
    models: deps.models,
    imageDir: deps.imageDir,
  };
}

export async function saveVisionConfig(deps: VisionConfigDeps, body: VisionConfigBody): Promise<VisionConfig> {
  if (body.prompt !== undefined) {
    const prompt = body.prompt.trim();
    if (!prompt) throw new Error('the vision prompt cannot be empty');
    if (prompt.length > MAX_PROMPT_CHARS) {
      throw new Error(`the vision prompt is too long (max ${MAX_PROMPT_CHARS.toLocaleString()} characters)`);
    }
    await deps.settings.set('vision_prompt', prompt);
  }
  if (body.modelId !== undefined) {
    if (!knownConnection(deps, body.modelId)) {
      throw new Error('that vision model does not name a configured connection');
    }
    // Selecting the current fallback as the new primary would leave the two identical, which means
    // "retry the same failing connection" — clear it rather than refusing, since the user's intent
    // is unambiguous and making them unset the fallback first is a worse trade.
    const existingFallback = await deps.settings.get('vision_fallback_model_id');
    if (existingFallback && existingFallback === body.modelId) {
      await deps.settings.set('vision_fallback_model_id', '');
    }
    await deps.settings.set('vision_model_id', body.modelId);
  }
  if (body.fallbackModelId !== undefined) {
    // null clears it; anything else must name a configured connection and must differ from the
    // primary, since a fallback identical to the primary would just retry the same failing
    // connection.
    if (body.fallbackModelId === null) {
      await deps.settings.set('vision_fallback_model_id', '');
    } else {
      if (!knownConnection(deps, body.fallbackModelId)) {
        throw new Error('that fallback model does not name a configured connection');
      }
      const primary = (await deps.settings.get('vision_model_id')) ?? deps.models.find((option) => option.isActive)?.id ?? deps.models[0]?.id ?? null;
      if (body.fallbackModelId === primary) {
        throw new Error('the fallback must be a different connection from the primary');
      }
      await deps.settings.set('vision_fallback_model_id', body.fallbackModelId);
    }
  }
  return getVisionConfig(deps);
}

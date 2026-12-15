/**
 * @file orchestrator/src/server/admin/decisionModelsRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role IO Wrapper — the Decision Model family, its default, and the admin vision pair
 * @description
 * /v1/admin/decision-models* (list, create, patch, delete, test), /v1/admin/decision-settings
 * (which Decision Model is the deployment default), and /v1/admin/vision-settings.
 *
 * The vision pair lives here because it is the admin half of the same "which model does this
 * feature use" question, and it reads/writes the exact same config the Vision page does — it goes
 * through vision/visionRoutes.ts's visionConfigDeps rather than duplicating what a vision config
 * read needs.
 *
 * The decision-settings GET falls back to the first model when the stored id no longer exists, so
 * a deleted default never leaves the picker with nothing selected. The test route always answers
 * 200 with {ok:false,error} rather than a status code: it is a diagnostic, and a model that fails
 * to answer is a result, not a bad request. It is attributed to the workspace's oldest user
 * because llm_calls requires an owner and the gate (principles.md §14) refuses a call without
 * a context.
 *
 * @api-declaration
 * handleAdminDecisionModelsList(res, deps) — GET /v1/admin/decision-models
 * handleAdminDecisionModelsCreate(req, res, deps) — POST /v1/admin/decision-models
 * handleAdminDecisionModelsUpdate(req, res, deps, id) — POST /v1/admin/decision-models/:id
 * handleAdminDecisionModelsDelete(res, deps, id) — DELETE /v1/admin/decision-models/:id
 * handleAdminDecisionModelsTest(res, deps, id) — POST /v1/admin/decision-models/:id/test
 * handleAdminDecisionSettingsGet(res, deps) — GET /v1/admin/decision-settings
 * handleAdminDecisionSettingsSet(req, res, deps) — POST /v1/admin/decision-settings
 * handleAdminVisionSettingsGet(res, deps) — GET /v1/admin/vision-settings
 * handleAdminVisionSettingsSet(req, res, deps) — POST /v1/admin/vision-settings
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, settings store, one LLM call on test)
 *     state_ownership: []
 *     external_io:     [Postgres, LLM]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { createDecisionModelProvider, createDecisionModelStore } from '../../io/decisionModels/index.js';
import { runWithCallContext } from '../../io/llm/callContext.js';
import { getVisionConfig, saveVisionConfig } from '../../io/vision/visionConfig.js';
import { parseDecisionDefault, parseDecisionModelCreate, parseDecisionModelUpdate, parseVisionSettings } from '../connections/parsing.js';
import { readJsonBody, sendBodyReadError, sendJson } from '../httpUtils.js';
import { visionConfigDeps } from '../vision/visionRoutes.js';
import type { AdminRouteDeps } from './deps.js';

export async function handleAdminDecisionModelsList(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const [models, defaultId] = await Promise.all([
    createDecisionModelStore(deps.db).list(),
    deps.settings.get('default_decision_model_id'),
  ]);
  sendJson(res, 200, {
    models: models.map((model) => ({ ...model, isDefault: model.id === defaultId })),
  });
}

export async function handleAdminDecisionModelsCreate(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const parsed = parseDecisionModelCreate(raw);
  if (!parsed) {
    sendJson(res, 400, { error: 'expected { name, provider: "openrouter-decisions"|"llm-connection", model?, connectionId? }' });
    return;
  }
  try {
    sendJson(res, 201, await createDecisionModelStore(deps.db).create(parsed));
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'failed to create Decision Model' });
  }
}

export async function handleAdminDecisionModelsUpdate(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps, id: string): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const parsed = parseDecisionModelUpdate(raw);
  if (!parsed) {
    sendJson(res, 400, { error: 'expected a Decision Model patch' });
    return;
  }
  try {
    const updated = await createDecisionModelStore(deps.db).update(id, parsed);
    if (!updated) {
      sendJson(res, 404, { error: 'Decision Model not found' });
      return;
    }
    sendJson(res, 200, updated);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'failed to update Decision Model' });
  }
}

export async function handleAdminDecisionModelsDelete(res: ServerResponse, deps: AdminRouteDeps, id: string): Promise<void> {
  const result = await createDecisionModelStore(deps.db).remove(id);
  if (result === 'not_found') sendJson(res, 404, { error: 'Decision Model not found' });
  else sendJson(res, 200, { deleted: true });
}

export async function handleAdminDecisionModelsTest(res: ServerResponse, deps: AdminRouteDeps, id: string): Promise<void> {
  const store = createDecisionModelStore(deps.db);
  const profile = await store.resolveById(id);
  if (!profile) {
    sendJson(res, 404, { error: 'Decision Model not found' });
    return;
  }
  const users = await deps.db.withSystemScope((session) => session.query<{ user_id: string }>(
    'select user_id from users order by created_at limit 1',
  ));
  if (!users[0]) {
    sendJson(res, 400, { error: 'no household user exists to attribute the test call to' });
    return;
  }
  const started = Date.now();
  try {
    const provider = await createDecisionModelProvider(profile, {
      credentials: deps.credentials,
      llmConnections: deps.llmConnections,
      db: deps.db,
      settings: deps.settings,
    });
    const result = await runWithCallContext({ taskId: 'decision-model-test', kind: 'system', userId: users[0].user_id }, () =>
      provider.decide({
        state: 'The sum of 2 and 2 is 4.',
        questions: {
          sum_is_four: { type: 'choice', criteria: { yes: 'The statement is correct.', no: 'The statement is incorrect.' } },
        },
      }));
    sendJson(res, 200, { ok: true, latencyMs: Date.now() - started, result });
  } catch (err) {
    sendJson(res, 200, { ok: false, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : String(err) });
  }
}

export async function handleAdminVisionSettingsGet(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  sendJson(res, 200, await getVisionConfig(await visionConfigDeps(deps)));
}

export async function handleAdminVisionSettingsSet(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const parsed = parseVisionSettings(raw);
  if (!parsed) {
    sendJson(res, 400, { error: 'expected { modelId?: string, fallbackModelId?: string|null, prompt?: string }' });
    return;
  }
  try {
    sendJson(res, 200, await saveVisionConfig(await visionConfigDeps(deps), parsed));
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'failed to save vision settings' });
  }
}

export async function handleAdminDecisionSettingsGet(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const models = await createDecisionModelStore(deps.db).list();
  const stored = await deps.settings.get('default_decision_model_id');
  const modelId = stored && models.some((model) => model.id === stored) ? stored : models[0]?.id ?? null;
  sendJson(res, 200, { modelId, models });
}

export async function handleAdminDecisionSettingsSet(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const modelId = parseDecisionDefault(raw);
  if (!modelId) {
    sendJson(res, 400, { error: 'expected { modelId: string }' });
    return;
  }
  const model = await createDecisionModelStore(deps.db).resolveById(modelId);
  if (!model) {
    sendJson(res, 404, { error: 'Decision Model not found' });
    return;
  }
  await deps.settings.set('default_decision_model_id', modelId);
  sendJson(res, 200, { modelId });
}

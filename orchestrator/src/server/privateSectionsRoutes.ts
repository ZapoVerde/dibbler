/**
 * @file orchestrator/src/server/privateSectionsRoutes.ts
 * @stamp 2026-11-17
 * @architectural-role IO Wrapper — the privacy prompt in front of the private Urge/Quotes sections
 * @description
 * GET /v1/private-sections (any authenticated member) and POST /v1/admin/private-sections (admin
 * only). The read is deliberately behind ordinary authentication rather than the admin gate: the
 * flagged member's own browser must be able to ask "is a password set?" on mount, while Settings'
 * admin unlock is the only place that can change it.
 *
 * The password is not a secret by §12's own test — quote rows are already RLS-scoped to their owner,
 * so it protects nothing the shared key has not already granted; it only stops a glance at an
 * unattended screen. That is why the read returns it in full rather than an "is configured" flag:
 * the overlay compares it locally, the same way the screen-lock overlay does.
 *
 * Who may see those sections at all is a separate question, answered by /v1/whoami's `flagged`
 * field (the literal users.is_admin column, without the usage report's open-until-configured rule).
 *
 * @api-declaration
 * handlePrivateSectionsGet(res, deps) — GET /v1/private-sections
 * handlePrivateSectionsSet(req, res, deps) — POST /v1/admin/private-sections
 *   { password, idle_minutes? }
 *
 * @contract
 *   assertions:
 *     purity:          impure (settings store IO)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { OrchestratorSettingsStore } from '../io/orchestratorSettings.js';
import {
  getPrivateSectionsSettings,
  parseSetPrivateSectionsBody,
  setPrivateSectionsSettings,
} from './adminServer.js';
import { readJsonBody, sendBodyReadError, sendJson } from './httpUtils.js';

export interface PrivateSectionsRouteDeps {
  settings: OrchestratorSettingsStore;
}

export async function handlePrivateSectionsGet(
  res: ServerResponse,
  deps: PrivateSectionsRouteDeps,
): Promise<void> {
  sendJson(res, 200, await getPrivateSectionsSettings(deps.settings));
}

export async function handlePrivateSectionsSet(
  req: IncomingMessage,
  res: ServerResponse,
  deps: PrivateSectionsRouteDeps,
): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }

  const parsed = parseSetPrivateSectionsBody(raw);
  if (!parsed) {
    sendJson(res, 400, {
      error:
        'expected { password: string, idle_minutes?: number } — send an empty password to turn the prompt off',
    });
    return;
  }

  await setPrivateSectionsSettings(deps.settings, parsed);
  // No restart needed — the overlay reads it on its next mount/reload.
  sendJson(res, 200, await getPrivateSectionsSettings(deps.settings));
}

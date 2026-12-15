/**
 * @file orchestrator/src/server/admin/bootSettingsRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role IO Wrapper — the deployment settings that are only read at boot
 * @description
 * GET/POST /v1/admin/calendar-settings and
 * /v1/admin/google-calendar-settings. Both apply live now: plugins/calendar's ICS loop resolves
 * the owner, mask, and feed URLs on every tick, and io/userIntegrations.ts includes the OAuth app
 * identity in its client cache stamp, so a changed client id/secret builds a new client on the
 * next resolution. Each POST answers 200 applied; neither restarts.
 *
 * docs/principles.md §13 — non-secret runtime config belongs in the database, not .env. Each
 * getter still falls back to its legacy DIBBLER_*-prefixed env var when the DB has no value yet,
 * so an existing deployment keeps working unchanged until someone actually visits Settings.
 *
 * docs/principles.md §13 — non-secret runtime config belongs in the database, not .env. Each
 * getter still falls back to its legacy DIBBLER_*-prefixed env var when the DB has no value yet,
 * so an existing deployment keeps working unchanged until someone actually visits Settings.
 *
 * @api-declaration
 * handleCalendarSettingsGet(res, deps) — GET /v1/admin/calendar-settings
 * handleCalendarSettingsSet(req, res, deps) — POST /v1/admin/calendar-settings
 * handleGoogleCalendarSettingsGet(res, deps) — GET /v1/admin/google-calendar-settings
 * handleGoogleCalendarSettingsSet(req, res, deps) — POST /v1/admin/google-calendar-settings
 *
 * @contract
 *   assertions:
 *     purity:          impure (settings store IO)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  getCalendarSettings,
  getGoogleCalendarSettings,
  parseSetCalendarSettingsBody,
  parseSetGoogleCalendarSettingsBody,
  setCalendarSettings,
  setGoogleCalendarSettings,
} from '../adminServer.js';
import { readJsonBody, sendBodyReadError, sendJson } from './../httpUtils.js';
import type { AdminRouteDeps } from './deps.js';

export async function handleCalendarSettingsGet(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  sendJson(res, 200, await getCalendarSettings(deps.settings));
}

export async function handleCalendarSettingsSet(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }

  const parsed = parseSetCalendarSettingsBody(raw);
  if (!parsed) {
    sendJson(res, 400, { error: 'expected { owner_user_id?: non-empty string, mask_work_calendar?: boolean }, at least one' });
    return;
  }

  await setCalendarSettings(deps.settings, parsed);
  sendJson(res, 200, { status: 'applied' });
}

export async function handleGoogleCalendarSettingsGet(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  sendJson(res, 200, await getGoogleCalendarSettings(deps.settings));
}

export async function handleGoogleCalendarSettingsSet(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }

  const parsed = parseSetGoogleCalendarSettingsBody(raw);
  if (!parsed) {
    sendJson(res, 400, {
      error: 'expected { client_id?: non-empty string, owner_user_id?: non-empty string, calendar_id?: non-empty string }, at least one',
    });
    return;
  }

  await setGoogleCalendarSettings(deps.settings, parsed);
  sendJson(res, 200, { status: 'applied' });
}

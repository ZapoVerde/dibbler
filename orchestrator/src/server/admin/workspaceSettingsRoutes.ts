/**
 * @file orchestrator/src/server/admin/workspaceSettingsRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role IO Wrapper — the deployment settings that are read live on every use
 * @description
 * GET/POST /v1/admin/timezone, /v1/admin/recipe-settings, /v1/admin/chat-memory-settings and
 * /v1/admin/notification-settings. Every one of these is read fresh by its consumer rather than
 * captured at boot — a chat turn reads the timezone, scale_recipe reads the default servings, the
 * memory sync tick reads its window/prompt fields, and send_push_notification reads the ntfy URL
 * and kill switch — so a POST here answers 200 immediately and never restarts.
 *
 * docs/principles.md §13 is the reason these live in the database at all: once Postgres is
 * reachable, non-secret runtime config belongs here, not in .env. The chat-memory GET also reports
 * the named connections, because its profile picker is populated from the live registry; a
 * connection name/model is not a secret (§12).
 *
 * @api-declaration
 * handleTimezoneGet(res, deps) — GET /v1/admin/timezone
 * handleTimezoneSet(req, res, deps) — POST /v1/admin/timezone
 * handleRecipeSettingsGet(res, deps) — GET /v1/admin/recipe-settings
 * handleRecipeSettingsSet(req, res, deps) — POST /v1/admin/recipe-settings
 * handleChatMemorySettingsGet(res, deps) — GET /v1/admin/chat-memory-settings
 * handleChatMemorySettingsSet(req, res, deps) — POST /v1/admin/chat-memory-settings
 * handleNotificationSettingsGet(res, deps) — GET /v1/admin/notification-settings
 * handleNotificationSettingsSet(req, res, deps) — POST /v1/admin/notification-settings
 *
 * @contract
 *   assertions:
 *     purity:          impure (settings store reads/writes, connection registry read)
 *     state_ownership: []
 *     external_io:     [Postgres (via the settings and connection stores)]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  getChatMemorySettings,
  getDefaultRecipeServings,
  getWorkspaceTimezone,
  getNotificationSettings,
  parseSetChatMemorySettingsBody,
  parseSetDefaultRecipeServingsBody,
  parseSetNotificationSettingsBody,
  parseSetTimezoneBody,
  setChatMemorySettings,
  setDefaultRecipeServings,
  setWorkspaceTimezone,
  setNotificationSettings,
} from '../adminServer.js';
import { readJsonBody, sendBodyReadError, sendJson } from '../httpUtils.js';
import type { AdminRouteDeps } from './deps.js';

export async function handleTimezoneGet(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const timezone = await getWorkspaceTimezone(deps.settings);
  sendJson(res, 200, { timezone });
}

export async function handleTimezoneSet(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }

  const value = parseSetTimezoneBody(raw);
  if (!value) {
    sendJson(res, 400, { error: 'expected { value: a valid IANA timezone name, e.g. "America/New_York" }' });
    return;
  }

  await setWorkspaceTimezone(deps.settings, value);
  // No restart needed — the very next chat turn reads it live (handleChatCompletions).
  sendJson(res, 200, { timezone: value });
}

export async function handleRecipeSettingsGet(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const defaultServings = await getDefaultRecipeServings(deps.settings);
  sendJson(res, 200, { defaultServings });
}

export async function handleRecipeSettingsSet(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }

  const value = parseSetDefaultRecipeServingsBody(raw);
  if (value === undefined) {
    sendJson(res, 400, { error: 'expected { value: a positive number }' });
    return;
  }

  await setDefaultRecipeServings(deps.settings, value);
  // No restart needed — the next scale_recipe call reads it live.
  sendJson(res, 200, { defaultServings: value });
}

// docs/chat-memory.md — the selectable connection names come from the live registry, everything
// else is live-read via adminServer.ts.
export async function handleChatMemorySettingsGet(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const [settings, connections] = await Promise.all([getChatMemorySettings(deps.settings), deps.llmConnections.list()]);
  sendJson(res, 200, { ...settings, profileNames: connections.map((row) => row.name), connections });
}

export async function handleChatMemorySettingsSet(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }

  const parsed = parseSetChatMemorySettingsBody(raw);
  if (!parsed) {
    sendJson(res, 400, {
      error:
        'expected at least one of { profile?, connection_mode?: "application-default"|"explicit", connection_id?, live_window_pairs?: positive number, sync_every_pairs?: positive number, ' +
        'chunk_summary_prompt?, distill_prompt?, workspace_memory_prompt? }',
    });
    return;
  }

  await setChatMemorySettings(deps.settings, parsed);
  // No restart needed — the next sync tick (orchestrator/src/orchestrator/chatMemorySync.ts) reads
  // every one of these live.
  const settings = await getChatMemorySettings(deps.settings);
  const connections = await deps.llmConnections.list();
  sendJson(res, 200, { ...settings, profileNames: connections.map((row) => row.name), connections });
}

export async function handleNotificationSettingsGet(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  sendJson(res, 200, await getNotificationSettings(deps.settings));
}

export async function handleNotificationSettingsSet(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }

  const parsed = parseSetNotificationSettingsBody(raw);
  if (!parsed) {
    sendJson(res, 400, { error: 'expected { server_url?: non-empty string, enabled?: boolean }, at least one' });
    return;
  }

  await setNotificationSettings(deps.settings, parsed);
  // No restart needed — the next send_push_notification call reads both fields live.
  sendJson(res, 200, await getNotificationSettings(deps.settings));
}

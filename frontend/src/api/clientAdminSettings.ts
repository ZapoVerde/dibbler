/**
 * @file frontend/src/api/clientAdminSettings.ts
 * @stamp 2026-11-17
 * @architectural-role IO Wrapper — vision/decision/timezone/recipe/notification/private-section/calendar/chat-memory/google settings
 * @description
 * The admin settings rows that are read live or on save: vision and decision defaults, household
 * timezone and recipe scale, notification endpoint, the Urge/Quotes privacy password, calendar and
 * Google Calendar settings, and the chat-memory pipeline. Every save here applies on the next use;
 * none of them restarts the process.
 *
 * IRC settings live in clientIrc.ts with the rest of the IRC family.
 *
 * @api-declaration
 * adminGetVisionSettings, adminSetVisionSettings, adminGetDecisionSettings,
 * adminSetDecisionSettings, adminGetTimezone, adminSetTimezone, adminGetDefaultRecipeServings,
 * adminSetDefaultRecipeServings, adminGetNotificationSettings, adminSetNotificationSettings,
 * getPrivateSectionsSettings, adminSetPrivateSectionsSettings, adminGetCalendarSettings,
 * adminSetCalendarSettings, adminGetChatMemorySettings, adminSetChatMemorySettings,
 * adminGetGoogleCalendarSettings, adminSetGoogleCalendarSettings
 *
 * @contract
 *   assertions:
 *     purity:          impure — every function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

import { ApiError, adminJson, authHeaders, parseErrorBody } from './clientHttp';
import type { CalendarSettings, ChatMemorySettings, DecisionModelSummary, GoogleCalendarSettings, NotificationSettings, PrivateSectionsSettings, VisionConfig } from './types';

export async function adminGetVisionSettings(adminKey: string | null): Promise<VisionConfig> {
  return adminJson('/v1/admin/vision-settings', adminKey);
}

export async function adminSetVisionSettings(
  body: { modelId?: string; fallbackModelId?: string | null; prompt?: string },
  adminKey: string | null,
): Promise<VisionConfig> {
  return adminJson('/v1/admin/vision-settings', adminKey, { method: 'POST', body });
}

export async function adminGetDecisionSettings(adminKey: string | null): Promise<{ modelId: string | null; models: DecisionModelSummary[] }> {
  return adminJson('/v1/admin/decision-settings', adminKey);
}

export async function adminSetDecisionSettings(modelId: string, adminKey: string | null): Promise<void> {
  await adminJson('/v1/admin/decision-settings', adminKey, { method: 'POST', body: { modelId } });
}

/** The workspace's IANA timezone (defaults to "UTC" server-side until ever set) — used to tell
 *  the LLM the actual current date/time on every chat turn (orchestrator's util/dateContext.ts).
 *  Unlike the connection picker, changing this needs no restart. */
export async function adminGetTimezone(adminKey: string | null): Promise<string> {
  const res = await fetch('/v1/admin/timezone', { headers: authHeaders(adminKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  const body = (await res.json()) as { timezone: string };
  return body.timezone;
}

/** Resolves once saved — no restart, no polling; the very next chat turn reads it live. */
export async function adminSetTimezone(timezone: string, adminKey: string | null): Promise<void> {
  const res = await fetch('/v1/admin/timezone', {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify({ value: timezone }),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
}

/** The workspace's default recipe scale ("always show recipes scaled for 6") — null until ever
 *  set, in which case scale_recipe falls back further to each recipe's own base_servings. Same
 *  no-restart shape as timezone: scale_recipe reads it live on every call. */
export async function adminGetDefaultRecipeServings(adminKey: string | null): Promise<number | null> {
  const res = await fetch('/v1/admin/recipe-settings', { headers: authHeaders(adminKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  const body = (await res.json()) as { defaultServings: number | null };
  return body.defaultServings;
}

/** Resolves once saved — no restart, no polling; the next scale_recipe call reads it live. */
export async function adminSetDefaultRecipeServings(value: number, adminKey: string | null): Promise<void> {
  const res = await fetch('/v1/admin/recipe-settings', {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify({ value }),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
}

/** ntfy_server_url/notifications_enabled (plugins/notifications) — same no-restart shape as
 *  timezone/recipe-settings: send_push_notification reads both live on every call. */
export async function adminGetNotificationSettings(adminKey: string | null): Promise<NotificationSettings> {
  const res = await fetch('/v1/admin/notification-settings', { headers: authHeaders(adminKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<NotificationSettings>;
}

/** Resolves once saved — no restart, no polling; the next send_push_notification call reads it live. */
export async function adminSetNotificationSettings(
  patch: { server_url?: string; enabled?: boolean },
  adminKey: string | null,
): Promise<void> {
  const res = await fetch('/v1/admin/notification-settings', {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
}

/** GET /v1/private-sections — the Urge/Quotes privacy password. Household auth (not the admin key):
 *  a flagged member's own browser needs to know whether to ask for a password before revealing the
 *  two sections. Not a secret by docs/principles.md §12 — it protects nothing the shared key
 *  has not already granted — so it is read back in full and compared client-side, the same posture
 *  as BigImagine's screen-lock overlay. `password: ''` means the prompt is off. */
export async function getPrivateSectionsSettings(apiKey: string | null): Promise<PrivateSectionsSettings> {
  const res = await fetch('/v1/private-sections', { headers: authHeaders(apiKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<PrivateSectionsSettings>;
}

/** POST /v1/admin/private-sections — sets or clears (with '') the privacy password, and stores how
 *  long the prompt stays unlocked after inactivity. Admin-key gated, like every other Settings
 *  save. */
export async function adminSetPrivateSectionsSettings(
  settings: { password: string; idleMinutes: number },
  adminKey: string | null,
): Promise<PrivateSectionsSettings> {
  const res = await fetch('/v1/admin/private-sections', {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify({ password: settings.password, idle_minutes: settings.idleMinutes }),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<PrivateSectionsSettings>;
}

/** docs/principles.md §13: non-secret runtime config, DB-backed and Settings-tab-editable
 *  rather than .env-only. The calendar ICS loop resolves these on every tick, so a save applies on
 *  the next pass without a restart. */
export async function adminGetCalendarSettings(adminKey: string | null): Promise<CalendarSettings> {
  const res = await fetch('/v1/admin/calendar-settings', { headers: authHeaders(adminKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<CalendarSettings>;
}

export async function adminSetCalendarSettings(
  patch: { owner_user_id?: string; mask_work_calendar?: boolean },
  adminKey: string | null,
): Promise<void> {
  const res = await fetch('/v1/admin/calendar-settings', {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
}

/** docs/chat-memory.md — mirrors SillyTavern-Canonize's own "Connections & Prompts" panel: a
 *  connection override for the rolling-sync pipeline plus a "default + bespoke" prompt per stage.
 *  Same no-restart shape as timezone/recipe-settings: chatMemorySync.ts reads all of this live on
 *  every tick. */
export async function adminGetChatMemorySettings(adminKey: string | null): Promise<ChatMemorySettings> {
  const res = await fetch('/v1/admin/chat-memory-settings', { headers: authHeaders(adminKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<ChatMemorySettings>;
}

export async function adminSetChatMemorySettings(
  patch: {
    profile?: string;
    connection_mode?: 'application-default' | 'explicit';
    connection_id?: string;
    live_window_pairs?: number;
    sync_every_pairs?: number;
    chunk_summary_prompt?: string;
    distill_prompt?: string;
    workspace_memory_prompt?: string;
  },
  adminKey: string | null,
): Promise<ChatMemorySettings> {
  const res = await fetch('/v1/admin/chat-memory-settings', {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<ChatMemorySettings>;
}

export async function adminGetGoogleCalendarSettings(adminKey: string | null): Promise<GoogleCalendarSettings> {
  const res = await fetch('/v1/admin/google-calendar-settings', { headers: authHeaders(adminKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<GoogleCalendarSettings>;
}

export async function adminSetGoogleCalendarSettings(
  patch: { client_id?: string; owner_user_id?: string; calendar_id?: string },
  adminKey: string | null,
): Promise<void> {
  const res = await fetch('/v1/admin/google-calendar-settings', {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
}

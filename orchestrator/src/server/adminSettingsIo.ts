/**
 * @file orchestrator/src/server/adminSettingsIo.ts
 * @stamp 2026-11-17
 * @architectural-role IO Wrapper — reads and writes the admin settings rows through injected stores
 * @description
 * The storage half of the admin settings surface: each getter reads one row family from the
 * injected OrchestratorSettingsStore (or the provider credential store) and each setter writes it.
 * Values arrive already validated by adminSettingsParsing.ts — this module moves them; it does not
 * decide whether they are well formed.
 *
 * Every value here is read live on the next use: timezone, recipe scale, notifications, chat memory,
 * calendar owner/mask/feeds, and the Google OAuth app. The calendar loop resolves its config per
 * tick, and the user-integration resolver includes the app identity in its client cache stamp, so a
 * save takes effect without a restart. Getters that predate the database fall back to their legacy
 * DIBBLER_*-prefixed env var when the row is unset, so an existing deployment keeps working.
 *
 * Never returns a plaintext or ciphertext credential value — listCredentials only ever reports
 * whether each fixed name (CREDENTIAL_NAMES) is configured and when it was last touched. Write-only
 * by construction (docs/principles.md §12).
 *
 * The deployment Google OAuth application settings live here too (docs/spec.md §6.7): the client id
 * and the legacy owner/calendar-id values used by the ICS feeds. The client secret stays in
 * provider_credentials (§12). The per-member refresh tokens do not live here — they are
 * user_credentials, written by server/userIntegrationRoutes.ts, and never readable from this admin
 * surface.
 *
 * @api-declaration
 * listCredentials(store) — CredentialSummary[] for every fixed name in CREDENTIAL_NAMES
 * setCredential(store, name, value) — encrypts + upserts the one named credential
 * getWorkspaceTimezone(store) — the stored IANA zone name, or 'UTC' if never set
 * setWorkspaceTimezone(store, value) — upserts workspace_timezone
 * getDefaultRecipeServings(store) — the stored default target serving count, or null if never set
 * setDefaultRecipeServings(store, value) — upserts default_recipe_servings
 * getNotificationSettings(store) — { serverUrl, enabled }, no env fallback
 * setNotificationSettings(store, body) — upserts whichever of ntfy_server_url/
 *   notifications_enabled was given
 * getPrivateSectionsSettings(store) — { password, idleMinutes } for the Urge/Quotes privacy prompt;
 *   '' = off, 0 idle minutes = never re-lock
 * setPrivateSectionsSettings(store, body) — upserts private_sections_password, and
 *   private_sections_idle_minutes when the body carries one
 * getChatMemorySettings(store) — the chat-memory overrides plus their built-in defaults
 * setChatMemorySettings(store, body) — upserts whichever chat-memory fields were given
 * getCalendarSettings(store) — { ownerUserId, maskWorkCalendar }, DB value or env fallback
 * setCalendarSettings(store, body) — upserts whichever of calendar_owner_user_id/
 *   mask_work_calendar was given
 * getGoogleCalendarSettings(store) — the OAuth app and legacy ICS owner settings
 * setGoogleCalendarSettings(store, body) — upserts whichever google_calendar_* value was given
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected stores)
 *     state_ownership: []
 *     external_io:     [Postgres (via the stores it's given); the configured LLM provider APIs]
 */

import type { CredentialSummary, ProviderCredentialStore } from '../io/providerCredentials.js';
import { DEFAULT_HOUSEHOLD_TIMEZONE } from '../io/orchestratorSettings.js';
import type { OrchestratorSettingsStore } from '../io/orchestratorSettings.js';
import { DEFAULT_CHAT_CHUNK_SUMMARY_PROMPT } from '../io/chatMemory/classifyChatChunk.js';
import { DEFAULT_DISTILL_CHAT_MEMORY_PROMPT } from '../io/chatMemory/distillChatMemory.js';
import { DEFAULT_HOUSEHOLD_MEMORY_PROMPT } from '../io/chatMemory/classifyWorkspaceMemory.js';
import {
  DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES,
  normalizePrivateSectionsIdleMinutes,
} from './adminSettingsParsing.js';
import type {
  PrivateSectionsSettings,
  SetCalendarSettingsBody,
  SetChatMemorySettingsBody,
  SetGoogleCalendarSettingsBody,
  SetNotificationSettingsBody,
  SetPrivateSectionsBody,
} from './adminSettingsParsing.js';

export function listCredentials(store: ProviderCredentialStore): Promise<CredentialSummary[]> {
  return store.list();
}

export function setCredential(
  store: ProviderCredentialStore,
  name: string,
  value: string,
  label?: string,
): Promise<void> {
  return store.set(name, value, label);
}

export async function getWorkspaceTimezone(store: OrchestratorSettingsStore): Promise<string> {
  return (await store.get('workspace_timezone')) ?? DEFAULT_HOUSEHOLD_TIMEZONE;
}

export function setWorkspaceTimezone(store: OrchestratorSettingsStore, value: string): Promise<void> {
  return store.set('workspace_timezone', value);
}

// --- Default recipe scale (docs/principles.md §13, §2 — the target serving count itself is
// not reasoning, just a stored number scale_recipe's arithmetic uses) ---
// Live-read shape, same as timezone: null (not a hardcoded number, unlike the timezone default) means
// scale_recipe should fall back further, to the recipe's own base_servings — there's no household-
// wide default that's a safe guess the way UTC is for timezone.

export async function getDefaultRecipeServings(store: OrchestratorSettingsStore): Promise<number | null> {
  const raw = await store.get('default_recipe_servings');
  if (raw === undefined) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function setDefaultRecipeServings(store: OrchestratorSettingsStore, value: number): Promise<void> {
  return store.set('default_recipe_servings', String(value));
}

// --- Notification settings (docs/principles.md §13, §2 — neither value is reasoning, one's a
// selector and the other a toggle) ---
// Live-read shape, same as timezone/recipe-settings: sendPushNotificationTool.ts reads both fresh
// on every call, so a Settings-tab edit — including turning the kill switch off — takes effect on
// the very next send_push_notification call, no restart.

export interface NotificationSettings {
  serverUrl: string | null;
  enabled: boolean;
}

export async function getNotificationSettings(store: OrchestratorSettingsStore): Promise<NotificationSettings> {
  const serverUrl = (await store.get('ntfy_server_url')) ?? null;
  const enabled = (await store.get('notifications_enabled')) === 'true';
  return { serverUrl, enabled };
}

export async function setNotificationSettings(store: OrchestratorSettingsStore, body: SetNotificationSettingsBody): Promise<void> {
  if (body.serverUrl !== undefined) await store.set('ntfy_server_url', body.serverUrl);
  if (body.enabled !== undefined) await store.set('notifications_enabled', String(body.enabled));
}

// --- Private sections (Habits and Goals' Urge + Quotes) ---
// The privacy prompt in front of the two reflection sections on a shared screen, ported from
// BigImagine's screen-lock overlay. Not a secret by §12's own test: quote rows are already RLS-scoped
// to their owner, so the password protects nothing the shared key/Access identity has not already
// granted — it only stops a glance at an unattended screen. It is plaintext, read back in full, and
// displayed in Settings, exactly like the screen-lock password it is modelled on.
// Empty (the default) means "no password prompt"; who may see the sections at all is separately
// gated by users.private_sections (0097, split off is_admin) in the frontend.

export async function getPrivateSectionsSettings(store: OrchestratorSettingsStore): Promise<PrivateSectionsSettings> {
  const [password, idle] = await Promise.all([
    store.get('private_sections_password'),
    store.get('private_sections_idle_minutes'),
  ]);
  return {
    password: password ?? '',
    idleMinutes:
      idle === undefined
        ? DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES
        : normalizePrivateSectionsIdleMinutes(idle),
  };
}

export async function setPrivateSectionsSettings(
  store: OrchestratorSettingsStore,
  body: SetPrivateSectionsBody,
): Promise<void> {
  const writes = [store.set('private_sections_password', body.password)];
  if (body.idleMinutes !== undefined) {
    writes.push(store.set('private_sections_idle_minutes', String(body.idleMinutes)));
  }
  await Promise.all(writes);
}

// --- Chat memory settings (docs/chat-memory.md) ---
// Mirrors SillyTavern-Canonize's own "Connections & Prompts" settings panel: a connection override
// for the rolling-sync pipeline's classification calls (unset = the workspace's active connection,
// same fallback shape as a chat's own params.profile), two timing knobs in turn-pairs, and a
// "default + bespoke" override per prompt. Read live on every sync tick
// (orchestrator/src/orchestrator/chatMemorySync.ts) — a save here takes effect on the next tick,
// no restart, same shape as notification/recipe settings above. The route handler attaches the
// selectable connection names from the live registry.

export interface ChatMemorySettings {
  profile: string | null;
  connectionMode: 'application-default' | 'explicit';
  connectionId: string | null;
  liveWindowPairs: number | null;
  syncEveryPairs: number | null;
  chunkSummaryPrompt: string;
  chunkSummaryPromptIsDefault: boolean;
  distillPrompt: string;
  distillPromptIsDefault: boolean;
  workspaceMemoryPrompt: string;
  workspaceMemoryPromptIsDefault: boolean;
}

export async function getChatMemorySettings(store: OrchestratorSettingsStore): Promise<ChatMemorySettings> {
  const [profile, mode, connectionId, liveRaw, syncRaw, chunkSummaryPrompt, distillPrompt, workspaceMemoryPrompt] = await Promise.all([
    store.get('chat_memory_profile'),
    store.get('chat_memory_connection_mode'),
    store.get('chat_memory_connection_id'),
    store.get('chat_memory_live_window_pairs'),
    store.get('chat_memory_sync_every_pairs'),
    store.get('chat_memory_chunk_summary_prompt'),
    store.get('chat_memory_distill_prompt'),
    store.get('chat_memory_memory_prompt'),
  ]);
  const connectionMode = mode === 'explicit' ? 'explicit' : 'application-default';
  return {
    profile: profile || null,
    connectionMode,
    connectionId: connectionId?.trim() || null,
    liveWindowPairs: liveRaw ? Number(liveRaw) : null,
    syncEveryPairs: syncRaw ? Number(syncRaw) : null,
    chunkSummaryPrompt: chunkSummaryPrompt || DEFAULT_CHAT_CHUNK_SUMMARY_PROMPT,
    chunkSummaryPromptIsDefault: !chunkSummaryPrompt,
    distillPrompt: distillPrompt || DEFAULT_DISTILL_CHAT_MEMORY_PROMPT,
    distillPromptIsDefault: !distillPrompt,
    workspaceMemoryPrompt: workspaceMemoryPrompt || DEFAULT_HOUSEHOLD_MEMORY_PROMPT,
    workspaceMemoryPromptIsDefault: !workspaceMemoryPrompt,
  };
}

export async function setChatMemorySettings(store: OrchestratorSettingsStore, body: SetChatMemorySettingsBody): Promise<void> {
  if (body.profile !== undefined) await store.set('chat_memory_profile', body.profile);
  if (body.connectionMode !== undefined) {
    await store.set('chat_memory_connection_mode', body.connectionMode);
    await store.set('chat_memory_connection_id', body.connectionMode === 'explicit' ? body.connectionId! : '');
  }
  if (body.liveWindowPairs !== undefined) await store.set('chat_memory_live_window_pairs', String(body.liveWindowPairs));
  if (body.syncEveryPairs !== undefined) await store.set('chat_memory_sync_every_pairs', String(body.syncEveryPairs));
  if (body.chunkSummaryPrompt !== undefined) await store.set('chat_memory_chunk_summary_prompt', body.chunkSummaryPrompt);
  if (body.distillPrompt !== undefined) await store.set('chat_memory_distill_prompt', body.distillPrompt);
  if (body.workspaceMemoryPrompt !== undefined) await store.set('chat_memory_memory_prompt', body.workspaceMemoryPrompt);
}

// --- Calendar settings (docs/principles.md §13) ---
// Live-read, same shape as timezone: plugins/calendar's ICS loop resolves the owner, mask and feed
// URLs on every tick, so a save applies on the next pass without a restart.

export interface CalendarSettings {
  ownerUserId: string | null;
  maskWorkCalendar: boolean;
}

export async function getCalendarSettings(store: OrchestratorSettingsStore): Promise<CalendarSettings> {
  const ownerUserId = (await store.get('calendar_owner_user_id')) ?? process.env.DIBBLER_CALENDAR_OWNER_USER_ID ?? null;
  const maskRaw = (await store.get('mask_work_calendar')) ?? process.env.DIBBLER_MASK_WORK_CALENDAR;
  return { ownerUserId, maskWorkCalendar: maskRaw === 'true' };
}

export async function setCalendarSettings(store: OrchestratorSettingsStore, body: SetCalendarSettingsBody): Promise<void> {
  if (body.ownerUserId !== undefined) await store.set('calendar_owner_user_id', body.ownerUserId);
  if (body.maskWorkCalendar !== undefined) await store.set('mask_work_calendar', String(body.maskWorkCalendar));
}

export interface GoogleCalendarSettings {
  clientId: string | null;
  ownerUserId: string | null;
  calendarId: string;
}

const DEFAULT_GOOGLE_CALENDAR_ID = 'primary';

export async function getGoogleCalendarSettings(store: OrchestratorSettingsStore): Promise<GoogleCalendarSettings> {
  const clientId = (await store.get('google_calendar_client_id')) ?? null;
  const ownerUserId = (await store.get('google_calendar_owner_user_id')) ?? null;
  const calendarId = (await store.get('google_calendar_id')) ?? DEFAULT_GOOGLE_CALENDAR_ID;
  return { clientId, ownerUserId, calendarId };
}

export async function setGoogleCalendarSettings(store: OrchestratorSettingsStore, body: SetGoogleCalendarSettingsBody): Promise<void> {
  if (body.clientId !== undefined) await store.set('google_calendar_client_id', body.clientId);
  if (body.ownerUserId !== undefined) await store.set('google_calendar_owner_user_id', body.ownerUserId);
  if (body.calendarId !== undefined) await store.set('google_calendar_id', body.calendarId);
}

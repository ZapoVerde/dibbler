/**
 * @file orchestrator/src/server/adminSettingsParsing.ts
 * @stamp 2026-11-17
 * @architectural-role Pure Function — validates and normalises every admin settings request body
 * @description
 * The request-parsing half of the admin settings surface: each parse*Body takes the raw decoded
 * JSON and returns the typed body the corresponding route writes, or `undefined` so the route can
 * answer 400. Also houses the Google OAuth consent-URL builders, which are pure string assembly.
 *
 * Deliberately contains no store access: reading and writing the settings rows is the IO Wrapper
 * next door (adminSettingsIo.ts). adminServer.ts remains the public import boundary and re-exports
 * both halves unchanged, so callers keep importing from there.
 *
 * The parse functions are defensive because their input is an operator/admin request body, not
 * hand-edited config — every shape is checked before it reaches a store, and an unrecognised value
 * (a timezone Intl rejects, an out-of-range serving count) is rejected here rather than failing later
 * in whichever module consumes the setting.
 *
 * One deliberate split: `parseSetCredentialBody` checks the *shape* of a credential name only.
 * Whether a name may be written depends on which packages are installed, which is a database
 * question (`providerCredentials.isWritable`), not a parsing one — see docs/extensions.md §1.
 *
 * @api-declaration
 * parseSetCredentialBody(raw) — validates {name, value} shape; undefined on any malformed shape.
 *   Whether the name is declared by an installed package is checked by the caller.
 * parseVisionCapableProfiles(raw) — the JSON array of profile names, or [] on bad input
 * parseSetTimezoneBody(raw) — validates {value} is a real IANA zone name Intl recognizes;
 *   undefined on any malformed shape or unrecognized name
 * parseSetDefaultRecipeServingsBody(raw) — validates {value} is a positive number; undefined on
 *   any malformed shape
 * parseSetNotificationSettingsBody(raw) — validates {server_url?, enabled?}, at least one present;
 *   undefined on any malformed shape
 * parseSetPrivateSectionsBody(raw) — validates {password: string, idle_minutes?: number}; an empty
 *   password is valid and means "no prompt"; an omitted timeout leaves the stored value alone;
 *   undefined on any malformed shape
 * parseSetChatMemorySettingsBody(raw) — validates the chat-memory overrides; undefined on any
 *   malformed shape or when no field is present
 * parseSetCalendarSettingsBody(raw) — validates {owner_user_id?, mask_work_calendar?}, at least
 *   one present; undefined on any malformed shape
 * parseSetGoogleCalendarSettingsBody(raw) — validates {client_id?, owner_user_id?, calendar_id?},
 *   at least one present; undefined on any malformed shape
 * buildGoogleAuthUrl(clientId, redirectUri, state) — Google's OAuth consent URL, offline access +
 *   forced re-consent so a refresh token is issued even on a second connection attempt
 * buildGoogleGmailAuthUrl(clientId, redirectUri, state) — the same URL scoped to Gmail modify
 *
 * @contract
 *   assertions:
 *     purity:          pure (input in, derived output out; no store or network access)
 *     state_ownership: []
 *     external_io:     []
 */

export interface SetCredentialBody {
  name: string;
  value: string;
}

/** Credential names are SQL identifiers by construction, same shape keyRegistry validates. */
const CREDENTIAL_NAME_PATTERN = /^[a-z0-9_]+$/;

/**
 * Shape only. Whether the name is *settable* is a separate question with a separate answer, because
 * it depends on which packages are installed: `providerCredentials.isWritable(name)` reads the
 * registry and consumer rows (docs/extensions.md §1). Splitting the two is what lets a third-party
 * package's credential be settable without a core constant edit, which is the whole point — the
 * constants here used to be the gate, and they only ever knew about our own packages.
 *
 * A name-shaped string that no package declares is refused at the route, with a message naming that
 * fact rather than the old "not one of the known credential names", which was true and unhelpful.
 */
export function parseSetCredentialBody(raw: unknown): SetCredentialBody | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { name, value } = raw as Record<string, unknown>;
  if (typeof name !== 'string' || !CREDENTIAL_NAME_PATTERN.test(name)) return undefined;
  if (typeof value !== 'string' || value.length === 0) return undefined;
  return { name, value };
}

// llm_vision_capable_profiles' value is a JSON array of profile names, the one setting here that
// isn't a bare scalar (io/orchestratorSettings.ts's own preamble explains why) — parsed
// defensively since it's operator/admin-set indirectly via this route, not hand-edited. Exported
// so index.ts's boot sequence can reuse the exact same parse when splicing the flag onto every
// profile via profiles.ts's withOverriddenSupportsVision, rather than a second copy of this logic.
export function parseVisionCapableProfiles(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((name) => typeof name === 'string') ? parsed : [];
  } catch {
    return [];
  }
}

function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function parseSetTimezoneBody(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { value } = raw as Record<string, unknown>;
  if (typeof value !== 'string' || value.length === 0 || !isValidTimeZone(value)) return undefined;
  return value;
}

export function parseSetDefaultRecipeServingsBody(raw: unknown): number | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { value } = raw as Record<string, unknown>;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return value;
}

export interface SetNotificationSettingsBody {
  serverUrl?: string;
  enabled?: boolean;
}

export function parseSetNotificationSettingsBody(raw: unknown): SetNotificationSettingsBody | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { server_url, enabled } = raw as Record<string, unknown>;
  if (server_url === undefined && enabled === undefined) return undefined;
  if (server_url !== undefined && (typeof server_url !== 'string' || server_url.length === 0)) return undefined;
  if (enabled !== undefined && typeof enabled !== 'boolean') return undefined;
  return {
    serverUrl: typeof server_url === 'string' ? server_url : undefined,
    enabled: typeof enabled === 'boolean' ? enabled : undefined,
  };
}

export const DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES = 5;
export const MAX_PRIVATE_SECTIONS_IDLE_MINUTES = 240;

/** Round and clamp a stored or submitted timeout. Invalid input (including a blank string) falls
 *  back to the default rather than turning the prompt off by accident. 0 is a real value: never
 *  re-lock. */
export function normalizePrivateSectionsIdleMinutes(value: unknown): number {
  if (typeof value === 'string' && value.trim() === '') {
    return DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES;
  }
  const minutes = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(minutes)) return DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES;
  return Math.min(MAX_PRIVATE_SECTIONS_IDLE_MINUTES, Math.max(0, Math.round(minutes)));
}

export interface PrivateSectionsSettings {
  password: string;
  /** Minutes the prompt stays unlocked after the last interaction. 0 = never re-lock. */
  idleMinutes: number;
}

export interface SetPrivateSectionsBody {
  password: string;
  /** Omitted means "leave the stored timeout alone" — an older client that only sends a password. */
  idleMinutes?: number;
}

export function parseSetPrivateSectionsBody(raw: unknown): SetPrivateSectionsBody | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { password, idle_minutes } = raw as Record<string, unknown>;
  // An empty string is a valid value — it is how the password prompt is turned off again.
  if (typeof password !== 'string') return undefined;
  if (idle_minutes === undefined) return { password };
  if (typeof idle_minutes !== 'number' || !Number.isFinite(idle_minutes)) return undefined;
  return { password, idleMinutes: normalizePrivateSectionsIdleMinutes(idle_minutes) };
}

export interface SetChatMemorySettingsBody {
  profile?: string;
  connectionMode?: 'application-default' | 'explicit';
  connectionId?: string;
  liveWindowPairs?: number;
  syncEveryPairs?: number;
  chunkSummaryPrompt?: string;
  distillPrompt?: string;
  workspaceMemoryPrompt?: string;
}

// Every field is optional and independently settable; an empty string on any prompt field clears
// the override back to its built-in default (there is no separate "reset" endpoint — see
// io/orchestratorSettings.ts's own doc on this). Wire keys are snake_case, same convention as
// every other parseSet*Body in this file (server_url, mask_work_calendar, ...).
export function parseSetChatMemorySettingsBody(raw: unknown): SetChatMemorySettingsBody | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { profile, connection_mode, connection_id, live_window_pairs, sync_every_pairs, chunk_summary_prompt, distill_prompt, workspace_memory_prompt } =
    raw as Record<string, unknown>;
  if (
    profile === undefined &&
    connection_mode === undefined &&
    connection_id === undefined &&
    live_window_pairs === undefined &&
    sync_every_pairs === undefined &&
    chunk_summary_prompt === undefined &&
    distill_prompt === undefined &&
    workspace_memory_prompt === undefined
  ) {
    return undefined;
  }
  if (profile !== undefined && typeof profile !== 'string') return undefined;
  if (connection_mode !== undefined && connection_mode !== 'application-default' && connection_mode !== 'explicit') return undefined;
  if (connection_id !== undefined && typeof connection_id !== 'string') return undefined;
  if (connection_mode === 'explicit' && (typeof connection_id !== 'string' || connection_id.trim() === '')) return undefined;
  if (connection_mode === 'application-default' && typeof connection_id === 'string' && connection_id !== '') return undefined;
  if (live_window_pairs !== undefined && (typeof live_window_pairs !== 'number' || live_window_pairs <= 0)) return undefined;
  if (sync_every_pairs !== undefined && (typeof sync_every_pairs !== 'number' || sync_every_pairs <= 0)) return undefined;
  if (chunk_summary_prompt !== undefined && typeof chunk_summary_prompt !== 'string') return undefined;
  if (distill_prompt !== undefined && typeof distill_prompt !== 'string') return undefined;
  if (workspace_memory_prompt !== undefined && typeof workspace_memory_prompt !== 'string') return undefined;
  return {
    profile: profile as string | undefined,
    connectionMode: connection_mode as 'application-default' | 'explicit' | undefined,
    connectionId: connection_id as string | undefined,
    liveWindowPairs: live_window_pairs as number | undefined,
    syncEveryPairs: sync_every_pairs as number | undefined,
    chunkSummaryPrompt: chunk_summary_prompt as string | undefined,
    distillPrompt: distill_prompt as string | undefined,
    workspaceMemoryPrompt: workspace_memory_prompt as string | undefined,
  };
}

export interface SetCalendarSettingsBody {
  ownerUserId?: string;
  maskWorkCalendar?: boolean;
}

export function parseSetCalendarSettingsBody(raw: unknown): SetCalendarSettingsBody | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { owner_user_id, mask_work_calendar } = raw as Record<string, unknown>;
  if (owner_user_id === undefined && mask_work_calendar === undefined) return undefined;
  if (owner_user_id !== undefined && (typeof owner_user_id !== 'string' || owner_user_id.length === 0)) return undefined;
  if (mask_work_calendar !== undefined && typeof mask_work_calendar !== 'boolean') return undefined;
  return {
    ownerUserId: typeof owner_user_id === 'string' ? owner_user_id : undefined,
    maskWorkCalendar: typeof mask_work_calendar === 'boolean' ? mask_work_calendar : undefined,
  };
}

// --- Google Calendar OAuth (docs/principles.md §12-13, docs/spec.md §6.7) ---

const GOOGLE_OAUTH_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const GOOGLE_GMAIL_OAUTH_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
// The full manage scope: list/search, read/export, upload, move, rename, trash, delete and share.
// It is a restricted scope; a published (non-Testing) OAuth app is what keeps the refresh token
// from expiring every seven days.
const GOOGLE_DRIVE_OAUTH_SCOPE = 'https://www.googleapis.com/auth/drive';

export function buildGoogleAuthUrl(
  clientId: string,
  redirectUri: string,
  state: string,
  scope: string = GOOGLE_OAUTH_SCOPE,
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope,
    access_type: 'offline',
    prompt: 'consent', // forces a refresh_token even if this Google account already granted access once before
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export function buildGoogleGmailAuthUrl(clientId: string, redirectUri: string, state: string): string {
  return buildGoogleAuthUrl(clientId, redirectUri, state, GOOGLE_GMAIL_OAUTH_SCOPE);
}

export function buildGoogleDriveAuthUrl(clientId: string, redirectUri: string, state: string): string {
  return buildGoogleAuthUrl(clientId, redirectUri, state, GOOGLE_DRIVE_OAUTH_SCOPE);
}

export interface SetGoogleCalendarSettingsBody {
  clientId?: string;
  ownerUserId?: string;
  calendarId?: string;
}

export function parseSetGoogleCalendarSettingsBody(raw: unknown): SetGoogleCalendarSettingsBody | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { client_id, owner_user_id, calendar_id } = raw as Record<string, unknown>;
  if (client_id === undefined && owner_user_id === undefined && calendar_id === undefined) return undefined;
  if (client_id !== undefined && (typeof client_id !== 'string' || client_id.length === 0)) return undefined;
  if (owner_user_id !== undefined && (typeof owner_user_id !== 'string' || owner_user_id.length === 0)) return undefined;
  if (calendar_id !== undefined && (typeof calendar_id !== 'string' || calendar_id.length === 0)) return undefined;
  return {
    clientId: typeof client_id === 'string' ? client_id : undefined,
    ownerUserId: typeof owner_user_id === 'string' ? owner_user_id : undefined,
    calendarId: typeof calendar_id === 'string' ? calendar_id : undefined,
  };
}

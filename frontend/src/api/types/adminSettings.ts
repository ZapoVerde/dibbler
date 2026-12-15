/**
 * @file frontend/src/api/types/adminSettings.ts
 * @stamp 2026-11-17
 * @architectural-role Pure Function — hand-written admin settings shapes for notifications, private sections, Google Calendar and chat memory
 * @description
 * The point settings the admin server returns for tabs that are not connection registries:
 * notification delivery, the Urge/Quotes password gate, the Google Calendar OAuth wiring, and
 * chat memory. `ChatMemorySettings` embeds `LlmConnectionSummary` because the memory tab picks
 * a connection inline, the same split as ActiveProfileSetting.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * NotificationSettings — the push server URL and enabled flag
 * PrivateSectionsSettings — the optional Urge/Quotes password (empty means no prompt) and how long
 *   the prompt stays unlocked after inactivity (0 = never re-lock)
 * GoogleCalendarSettings — owner, client id and target calendar
 * ChatMemorySettings — connection mode, prompt text, and the live/sync window sizes
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { LlmConnectionSummary } from './adminConnections.js';

// orchestrator/src/server/adminServer.ts getNotificationSettings()
export interface NotificationSettings {
  serverUrl: string | null;
  enabled: boolean;
}

// orchestrator/src/server/adminServer.ts getPrivateSectionsSettings()
export interface PrivateSectionsSettings {
  /** '' means "no password prompt" — the flag gate alone decides who sees Urge and Quotes. */
  password: string;
  /** Minutes the prompt stays unlocked after the last interaction. 0 = never re-lock. */
  idleMinutes: number;
}

// orchestrator/src/server/adminServer.ts getGoogleCalendarSettings()
export interface GoogleCalendarSettings {
  clientId: string | null;
  ownerUserId: string | null;
  calendarId: string;
}

// orchestrator/src/server/adminServer.ts getChatMemorySettings() + httpServer.ts's route handler
// (which attaches profileNames from deps.llmProfiles, same split as ActiveProfileSetting).
export interface ChatMemorySettings {
  profile: string | null;
  connectionMode: 'application-default' | 'explicit';
  connectionId: string | null;
  profileNames: string[];
  connections: LlmConnectionSummary[];
  liveWindowPairs: number | null;
  syncEveryPairs: number | null;
  chunkSummaryPrompt: string;
  chunkSummaryPromptIsDefault: boolean;
  distillPrompt: string;
  distillPromptIsDefault: boolean;
  workspaceMemoryPrompt: string;
  workspaceMemoryPromptIsDefault: boolean;
}

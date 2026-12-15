/**
 * @file orchestrator/src/server/adminServer.ts
 * @stamp 2026-11-09
 * @architectural-role Pure Function — compatibility façade; the behaviour lives in the modules it names
 * @description
 * The public import boundary for the admin settings surface. Other code imports these names from
 * this path, so it stays as a two-line-per-role façade rather than forcing those callers to care
 * where the implementation moved. This file contains no implementation and must not accumulate
 * any again.
 *
 * It used to mix two of §8's categories — pure request parsing and credential/settings store IO —
 * which is the defect §8 calls out. The split puts one role in each file:
 *
 *   adminSettingsParsing.ts   Pure Function — validates and normalises every admin settings body,
 *                             plus the Google OAuth consent-URL builders
 *   adminSettingsIo.ts        IO Wrapper — reads and writes the settings rows through the injected
 *                             stores, including the write-only provider credential store
 *
 * The admin surface is still gated by the single static admin bearer key
 * (DIBBLER_ADMIN_API_KEY), checked in httpServer.ts via isAdminAuthenticated — deliberately not
 * ApiKeyStore/DIBBLER_API_KEYS, since this isn't user data and there is no admin/regular
 * distinction in that per-household-member map (nor should there be one bolted on for this).
 * Credentials can be set/rotated, never viewed back (§12); a getter's env fallback keeps an
 * existing deployment working until someone actually visits Settings.
 *
 * @api-declaration
 * Re-exports every name this path exported before the split, with identical signatures:
 *   parsing — parseSetCredentialBody, parseVisionCapableProfiles, parseSetTimezoneBody,
 *     parseSetDefaultRecipeServingsBody, parseSetNotificationSettingsBody,
 *     parseSetPrivateSectionsBody, parseSetChatMemorySettingsBody,
 *     parseSetCalendarSettingsBody, parseSetGoogleCalendarSettingsBody, buildGoogleAuthUrl,
 *     buildGoogleGmailAuthUrl, buildGoogleDriveAuthUrl, and the body interfaces they return
 *   IO — listCredentials, setCredential, getWorkspaceTimezone, setWorkspaceTimezone,
 *     getDefaultRecipeServings, setDefaultRecipeServings, getNotificationSettings,
 *     setNotificationSettings, getPrivateSectionsSettings, setPrivateSectionsSettings,
 *     getChatMemorySettings, setChatMemorySettings, getCalendarSettings, setCalendarSettings,
 *     getGoogleCalendarSettings, setGoogleCalendarSettings, and the settings interfaces they return
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export {
  buildGoogleAuthUrl,
  buildGoogleDriveAuthUrl,
  buildGoogleGmailAuthUrl,
  parseSetCalendarSettingsBody,
  parseSetChatMemorySettingsBody,
  parseSetCredentialBody,
  parseSetDefaultRecipeServingsBody,
  parseSetGoogleCalendarSettingsBody,
  parseSetNotificationSettingsBody,
  parseSetPrivateSectionsBody,
  parseSetTimezoneBody,
  parseVisionCapableProfiles,
} from './adminSettingsParsing.js';
export type {
  PrivateSectionsSettings,
  SetCalendarSettingsBody,
  SetChatMemorySettingsBody,
  SetCredentialBody,
  SetGoogleCalendarSettingsBody,
  SetNotificationSettingsBody,
} from './adminSettingsParsing.js';

export {
  getCalendarSettings,
  getChatMemorySettings,
  getDefaultRecipeServings,
  getGoogleCalendarSettings,
  getWorkspaceTimezone,
  getNotificationSettings,
  getPrivateSectionsSettings,
  listCredentials,
  setCalendarSettings,
  setChatMemorySettings,
  setCredential,
  setDefaultRecipeServings,
  setGoogleCalendarSettings,
  setWorkspaceTimezone,
  setNotificationSettings,
  setPrivateSectionsSettings,
} from './adminSettingsIo.js';
export type {
  CalendarSettings,
  ChatMemorySettings,
  GoogleCalendarSettings,
  NotificationSettings,
} from './adminSettingsIo.js';

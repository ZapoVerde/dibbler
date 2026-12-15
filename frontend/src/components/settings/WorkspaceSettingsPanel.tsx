/**
 * @file frontend/src/components/settings/WorkspaceSettingsPanel.tsx
 * @stamp 2026-11-17
 * @architectural-role Stateful Owner — the Household tab of Settings
 * @description
 * The DB-backed household values: timezone, default recipe scale, notifications, the
 * private-sections password, and the provider-credential table. Loads its own data once the
 * Settings page has unlocked the admin key, so the page shell stays free of domain fetches. The
 * theme toggle lives in My settings now — a display preference belongs to the person, not the
 * household, and it must not require an admin key.
 *
 * Membership moved to its own Users tab (components/settings/UsersPanel.tsx) in migration 0097,
 * because a member list is a different question from "how is this workspace configured" — and
 * because it is the one tab that changes who can reach the deployment at all.
 *
 * Each fieldset is drawn by a presentation component under household/; the saved values, drafts and
 * status lines stay here, because they are one load and one set of saves for the whole tab.
 *
 * @api-declaration WorkspaceSettingsPanel — props: adminKey, apiKey.
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client, browser timer through CredentialsPanel)
 *     state_ownership: [timezone draft, default-servings draft, notification draft, private-sections password + idle-timeout drafts, credential list, save status lines]
 *     external_io:     [HTTP]
 */
import { useEffect, useState } from 'react';
import {
  ApiError,
  adminGetDefaultRecipeServings,
  adminGetNotificationSettings,
  adminGetTimezone,
  adminListCredentials,
  adminSetDefaultRecipeServings,
  adminSetNotificationSettings,
  adminSetPrivateSectionsSettings,
  adminSetTimezone,
  getPrivateSectionsSettings,
} from '../../api/client';
import type { CredentialSummary, NotificationSettings } from '../../api/types';
import { DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES, normalizePrivateSectionsIdleMinutes } from '../../lib/privateSectionsLock';
import CredentialsPanel from './CredentialsPanel';
import { WorkspaceNotificationsSection } from './workspace/WorkspaceNotificationsSection';
import { WorkspacePrivateSectionsSection } from './workspace/WorkspacePrivateSectionsSection';
import { WorkspaceScalingSection } from './workspace/WorkspaceScalingSection';
import { WorkspaceTimezoneSection } from './workspace/WorkspaceTimezoneSection';
import { browserTimezone, listTimezoneOptions } from './timezone';

interface WorkspaceSettingsPanelProps {
  adminKey: string | null;
  /** The deployment API key (null under Access SSO) — the private-sections read is household-
   *  authenticated rather than admin-gated, so it needs this rather than the admin key. */
  apiKey: string | null;
}

export default function WorkspaceSettingsPanel({ adminKey, apiKey }: WorkspaceSettingsPanelProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [credentials, setCredentials] = useState<CredentialSummary[]>([]);

  const [timezone, setTimezone] = useState('');
  const [selectedTimezone, setSelectedTimezone] = useState('');
  const [timezoneStatus, setTimezoneStatus] = useState('');
  const timezoneOptions = listTimezoneOptions();
  const deviceTimezone = browserTimezone();

  const [defaultServings, setDefaultServings] = useState<number | null>(null);
  const [selectedDefaultServings, setSelectedDefaultServings] = useState('');
  const [defaultServingsStatus, setDefaultServingsStatus] = useState('');

  const [ntfyServerUrl, setNtfyServerUrl] = useState('');
  const [selectedNtfyServerUrl, setSelectedNtfyServerUrl] = useState('');
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [selectedNotificationsEnabled, setSelectedNotificationsEnabled] = useState(false);
  const [notificationSettingsStatus, setNotificationSettingsStatus] = useState('');

  // The Urge/Quotes privacy prompt (PrivateSectionLock.tsx). Read back in full like the rest of
  // this tab — docs/principles.md §12: it protects nothing the shared key hasn't already
  // granted, it just stops a glance at a shared desktop. Blank means no prompt.
  const [privateSectionsPassword, setPrivateSectionsPassword] = useState('');
  const [savedPrivateSectionsPassword, setSavedPrivateSectionsPassword] = useState('');
  const [privateSectionsIdleMinutes, setPrivateSectionsIdleMinutes] = useState(
    DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES,
  );
  const [savedPrivateSectionsIdleMinutes, setSavedPrivateSectionsIdleMinutes] = useState(
    DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES,
  );
  const [privateSectionsStatus, setPrivateSectionsStatus] = useState('');

  function applyNotificationSettings(settings: NotificationSettings) {
    setNtfyServerUrl(settings.serverUrl ?? '');
    setSelectedNtfyServerUrl(settings.serverUrl ?? '');
    setNotificationsEnabled(settings.enabled);
    setSelectedNotificationsEnabled(settings.enabled);
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [creds, tz, defaultRecipeServings, notificationSettings, privateSections] = await Promise.all([
          adminListCredentials(adminKey),
          adminGetTimezone(adminKey),
          adminGetDefaultRecipeServings(adminKey),
          adminGetNotificationSettings(adminKey),
          // The read side is household-authenticated, not admin-key, so this passes the deployment
          // key (null under Access SSO, where the Access identity covers it). Resolved separately
          // and failure-tolerant: this field is the newest thing on the panel, and a deployment
          // whose orchestrator predates the route should still let the rest of Household load.
          getPrivateSectionsSettings(apiKey).catch(() => ({
            password: '',
            idleMinutes: DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES,
          })),
        ]);
        if (cancelled) return;
        setCredentials(creds);
        setTimezone(tz);
        setSelectedTimezone(tz);
        setDefaultServings(defaultRecipeServings);
        setSelectedDefaultServings(defaultRecipeServings === null ? '' : String(defaultRecipeServings));
        applyNotificationSettings(notificationSettings);
        setPrivateSectionsPassword(privateSections.password);
        setSavedPrivateSectionsPassword(privateSections.password);
        setPrivateSectionsIdleMinutes(normalizePrivateSectionsIdleMinutes(privateSections.idleMinutes));
        setSavedPrivateSectionsIdleMinutes(normalizePrivateSectionsIdleMinutes(privateSections.idleMinutes));
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof ApiError ? err.message : 'failed to load deployment settings');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [adminKey]);

  async function saveTimezone() {
    if (!selectedTimezone || selectedTimezone === timezone) return;
    setTimezoneStatus('');
    try {
      await adminSetTimezone(selectedTimezone, adminKey);
    } catch (err) {
      setTimezoneStatus(err instanceof ApiError ? `error: ${err.message}` : 'failed to save');
      return;
    }
    setTimezone(selectedTimezone);
    setTimezoneStatus('Saved — takes effect on the next message, no restart needed.');
  }

  async function saveDefaultServings() {
    const parsed = Number(selectedDefaultServings);
    if (!selectedDefaultServings || !Number.isFinite(parsed) || parsed <= 0 || parsed === defaultServings) return;
    setDefaultServingsStatus('');
    try {
      await adminSetDefaultRecipeServings(parsed, adminKey);
    } catch (err) {
      setDefaultServingsStatus(err instanceof ApiError ? `error: ${err.message}` : 'failed to save');
      return;
    }
    setDefaultServings(parsed);
    setDefaultServingsStatus('Saved — takes effect on the next recipe you scale, no restart needed.');
  }

  async function saveNotificationSettings() {
    if (selectedNtfyServerUrl === ntfyServerUrl && selectedNotificationsEnabled === notificationsEnabled) return;
    setNotificationSettingsStatus('');
    try {
      await adminSetNotificationSettings(
        {
          ...(selectedNtfyServerUrl ? { server_url: selectedNtfyServerUrl } : {}),
          enabled: selectedNotificationsEnabled,
        },
        adminKey,
      );
    } catch (err) {
      setNotificationSettingsStatus(err instanceof ApiError ? `error: ${err.message}` : 'failed to save');
      return;
    }
    if (selectedNtfyServerUrl) setNtfyServerUrl(selectedNtfyServerUrl);
    setNotificationsEnabled(selectedNotificationsEnabled);
    setNotificationSettingsStatus('Saved — takes effect on the next send_push_notification call, no restart needed.');
  }

  async function savePrivateSectionsSettings() {
    if (
      privateSectionsPassword === savedPrivateSectionsPassword &&
      privateSectionsIdleMinutes === savedPrivateSectionsIdleMinutes
    ) {
      return;
    }
    setPrivateSectionsStatus('');
    try {
      const saved = await adminSetPrivateSectionsSettings(
        { password: privateSectionsPassword, idleMinutes: privateSectionsIdleMinutes },
        adminKey,
      );
      setSavedPrivateSectionsPassword(saved.password);
      setPrivateSectionsPassword(saved.password);
      setSavedPrivateSectionsIdleMinutes(saved.idleMinutes);
      setPrivateSectionsIdleMinutes(saved.idleMinutes);
      const reLock =
        saved.idleMinutes === 0
          ? 'It stays unlocked until the page is reloaded.'
          : `It locks again after ${saved.idleMinutes} minute${saved.idleMinutes === 1 ? '' : 's'} without interaction.`;
      setPrivateSectionsStatus(
        saved.password
          ? `Saved — Urge and Quotes ask for this password on a phone or a desktop. ${reLock}`
          : 'Saved — the password prompt is off; the flagged account sees Urge and Quotes directly.',
      );
    } catch (err) {
      setPrivateSectionsStatus(err instanceof ApiError ? `error: ${err.message}` : 'failed to save');
    }
  }

  if (loading) return <div className="status">Loading deployment settings…</div>;
  if (loadError) return <div className="error-banner">{loadError}</div>;

  return (
    <>
      <WorkspaceTimezoneSection
        deviceTimezone={deviceTimezone}
        timezoneOptions={timezoneOptions}
        selectedTimezone={selectedTimezone}
        setSelectedTimezone={setSelectedTimezone}
        timezone={timezone}
        saveTimezone={saveTimezone}
        timezoneStatus={timezoneStatus}
      />

      <WorkspaceScalingSection
        selectedDefaultServings={selectedDefaultServings}
        setSelectedDefaultServings={setSelectedDefaultServings}
        saveDefaultServings={saveDefaultServings}
        defaultServings={defaultServings}
        defaultServingsStatus={defaultServingsStatus}
      />

      <WorkspaceNotificationsSection
        selectedNtfyServerUrl={selectedNtfyServerUrl}
        setSelectedNtfyServerUrl={setSelectedNtfyServerUrl}
        selectedNotificationsEnabled={selectedNotificationsEnabled}
        setSelectedNotificationsEnabled={setSelectedNotificationsEnabled}
        saveNotificationSettings={saveNotificationSettings}
        ntfyServerUrl={ntfyServerUrl}
        notificationsEnabled={notificationsEnabled}
        notificationSettingsStatus={notificationSettingsStatus}
      />

      <WorkspacePrivateSectionsSection
        privateSectionsPassword={privateSectionsPassword}
        setPrivateSectionsPassword={setPrivateSectionsPassword}
        privateSectionsIdleMinutes={privateSectionsIdleMinutes}
        setPrivateSectionsIdleMinutes={setPrivateSectionsIdleMinutes}
        savePrivateSectionsSettings={savePrivateSectionsSettings}
        savedPrivateSectionsPassword={savedPrivateSectionsPassword}
        savedPrivateSectionsIdleMinutes={savedPrivateSectionsIdleMinutes}
        privateSectionsStatus={privateSectionsStatus}
      />

      <CredentialsPanel adminKey={adminKey} credentials={credentials} />
    </>
  );
}

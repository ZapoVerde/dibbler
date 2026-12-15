/**
 * @file frontend/src/components/settings/IntegrationsPanel.tsx
 * @stamp 2026-11-07
 * @architectural-role Stateful Owner — the admin Integrations tab
 * @description
 * Only deployment-wide integration configuration lives here now:
 *
 *  - the read-only Cozi/Outlook ICS feeds and their owning user (CalendarSettingsPanel), and
 *  - the Google OAuth *application* (client id; the secret is the write-only
 *    `google_calendar_client_secret` in the Shared credentials table).
 *
 * Gmail, Google Calendar and Notion are per-member now. Their connect/disconnect controls live in
 * Settings → My settings (MyIntegrationsPanel), because the tokens belong to a person and no admin
 * route may read or replace them. What remains admin-side is the application identity every
 * member's connection is made against.
 *
 * @api-declaration IntegrationsPanel — props: adminKey.
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client)
 *     state_ownership: [calendar/google drafts and status lines]
 *     external_io:     [HTTP]
 */
import { useEffect, useState } from 'react';
import {
  ApiError,
  adminGetCalendarSettings,
  adminGetGoogleCalendarSettings,
  adminSetCalendarSettings,
  adminSetGoogleCalendarSettings,
} from '../../api/client';
import { Button, Input } from '../../ui';
import CalendarSettingsPanel from './CalendarSettingsPanel';
import {
  calendarDraftFrom,
  emptyCalendar,
  emptyGoogle,
  googleDraftFrom,
  type CalendarDraft,
  type GoogleDraft,
} from './integrationDrafts';

interface IntegrationsPanelProps {
  adminKey: string | null;
}

export default function IntegrationsPanel({ adminKey }: IntegrationsPanelProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [calendarSaved, setCalendarSaved] = useState<CalendarDraft>(emptyCalendar);
  const [calendarDraft, setCalendarDraft] = useState<CalendarDraft>(emptyCalendar);
  const [calendarStatus, setCalendarStatus] = useState('');

  const [googleSaved, setGoogleSaved] = useState<GoogleDraft>(emptyGoogle);
  const [googleDraft, setGoogleDraft] = useState<GoogleDraft>(emptyGoogle);
  const [googleStatus, setGoogleStatus] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [calendar, google] = await Promise.all([
          adminGetCalendarSettings(adminKey),
          adminGetGoogleCalendarSettings(adminKey),
        ]);
        if (cancelled) return;
        const nextCalendar = calendarDraftFrom(calendar);
        const nextGoogle = googleDraftFrom(google);
        setCalendarSaved(nextCalendar);
        setCalendarDraft(nextCalendar);
        setGoogleSaved(nextGoogle);
        setGoogleDraft(nextGoogle);
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof ApiError ? err.message : 'failed to load integrations');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [adminKey]);

  async function saveCalendar() {
    if (
      !calendarDraft.ownerUserId ||
      (calendarDraft.ownerUserId === calendarSaved.ownerUserId &&
        calendarDraft.maskWorkCalendar === calendarSaved.maskWorkCalendar)
    ) {
      return;
    }
    setCalendarStatus('');
    try {
      await adminSetCalendarSettings(
        { owner_user_id: calendarDraft.ownerUserId, mask_work_calendar: calendarDraft.maskWorkCalendar },
        adminKey,
      );
    } catch (err) {
      setCalendarStatus(err instanceof ApiError ? `error: ${err.message}` : 'failed to save');
      return;
    }
    setCalendarSaved(calendarDraft);
    setCalendarStatus('Saved — the next sync pass uses the new owner/mask. No restart needed.');
  }

  async function saveGoogle() {
    if (googleDraft.clientId === googleSaved.clientId) return;
    setGoogleStatus('');
    try {
      await adminSetGoogleCalendarSettings({ client_id: googleDraft.clientId || undefined }, adminKey);
    } catch (err) {
      setGoogleStatus(err instanceof ApiError ? `error: ${err.message}` : 'failed to save');
      return;
    }
    setGoogleSaved(googleDraft);
    setGoogleStatus('Saved — the next connection resolution builds against the new client id. No restart needed.');
  }

  if (loading) return <div className="status">Loading integrations…</div>;
  if (loadError) return <div className="error-banner">{loadError}</div>;

  return (
    <>
      <fieldset>
        <legend>Google OAuth app</legend>
        <p className="settings-intro">
          The Google Cloud application every member&rsquo;s Gmail and Calendar connection is made
          against. Members connect their own Google account under <strong>My settings</strong>;
          nobody&rsquo;s refresh token is stored or visible here. The client secret is the
          write-only <code>google_calendar_client_secret</code> in the Shared credentials table.
        </p>
        <label>
          Client id
          <br />
          <Input
            value={googleDraft.clientId}
            onChange={(event) => setGoogleDraft((prev) => ({ ...prev, clientId: event.target.value }))}
          />
        </label>{' '}
        <Button onClick={saveGoogle} disabled={googleDraft.clientId === googleSaved.clientId}>
          Save client id
        </Button>
        <div className="status">{googleStatus}</div>
      </fieldset>

      <CalendarSettingsPanel
        draft={calendarDraft}
        saved={calendarSaved}
        status={calendarStatus}
        onChange={(patch) => setCalendarDraft((prev) => ({ ...prev, ...patch }))}
        onSave={saveCalendar}
      />
    </>
  );
}

/**
 * @file frontend/src/components/settings/MyIntegrationsPanel.tsx
 * @stamp 2026-11-07
 * @architectural-role Stateful Owner — the member's own Gmail / Calendar / Notion connections
 * @description
 * Each member connects and disconnects their own accounts. The server stores the refresh token in
 * user_credentials (encrypted, RLS-scoped, write-only) and resolves it per call from the caller's
 * identity; there is no admin surface that can read or replace it, and no household fallback. So
 * this panel never shows a token — only whether this member is connected, and for Gmail which
 * mailbox it is.
 *
 * The Google consent screen navigates this tab away and Google redirects back to `/` with a status
 * query param. The effect below reads and clears that param, then reloads the status so the panel
 * reflects the new connection in the same visit.
 *
 * @api-declaration MyIntegrationsPanel — props: apiKey.
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client, browser history)
 *     state_ownership: [loaded connection status, Notion draft fields, status lines]
 *     external_io:     [HTTP]
 */
import { useEffect, useState } from 'react';
import {
  ApiError,
  disconnectMyIntegration,
  getMyIntegrationAuthUrl,
  getMyIntegrations,
  setMyNotionIntegration,
  type MyIntegrations,
} from '../../api/client';
import { Button, Input } from '../../ui';
import type { PluginMenuItem } from '../../lib/viewRegistry';

interface MyIntegrationsPanelProps {
  apiKey: string | null;
  /** The member-facing catalogue. Required, matching every other catalogue consumer: the Notion
   *  form is a package's feature, so with that add-on off there is nothing it could connect to. */
  plugins: readonly PluginMenuItem[];
}

export default function MyIntegrationsPanel({ apiKey, plugins }: MyIntegrationsPanelProps) {
  // `notion` is an add-on with a checkbox; Google's connectors are still core modules, so they need
  // no gate. Offering a token field for a capability that is not loaded would save a value nothing
  // reads, which is the half-state the checkbox work removed everywhere else.
  const notionEnabled = plugins.some((plugin) => plugin.id === 'notion' && plugin.enabled);
  const [status, setStatus] = useState<MyIntegrations | null>(null);
  const [loadError, setLoadError] = useState('');
  const [banner, setBanner] = useState('');
  const [busy, setBusy] = useState('');
  const [notionToken, setNotionToken] = useState('');
  const [notionDataSourceId, setNotionDataSourceId] = useState('');

  async function load(): Promise<void> {
    try {
      const next = await getMyIntegrations(apiKey);
      setStatus(next);
      setNotionDataSourceId(next.notion.dataSourceId ?? '');
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'failed to load your connections');
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey]);

  // Google redirects back to / with a one-shot status flag. Read and strip it, then refresh.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const gmail = params.get('google_gmail');
    const calendar = params.get('google_calendar');
    const result = gmail ?? calendar;
    if (!result) return;
    const label = gmail ? 'Gmail' : 'Google Calendar';
    if (result === 'connected') setBanner(`${label} connected.`);
    else if (result === 'denied') setBanner(`${label} connection cancelled — consent was not granted.`);
    else setBanner(`${label} connection failed — check the orchestrator logs.`);
    params.delete('google_gmail');
    params.delete('google_calendar');
    const query = params.toString();
    window.history.replaceState({}, '', query ? `?${query}` : window.location.pathname);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function connect(kind: 'gmail' | 'calendar'): Promise<void> {
    setBusy(kind);
    setBanner('');
    try {
      const url = await getMyIntegrationAuthUrl(kind, apiKey);
      // Same tab: Google redirects back here, and the effect above reports the outcome.
      window.location.href = url;
    } catch (err) {
      setBanner(err instanceof ApiError ? `error: ${err.message}` : 'failed to start the connection');
      setBusy('');
    }
  }

  async function disconnect(kind: 'gmail' | 'calendar' | 'notion'): Promise<void> {
    setBusy(kind);
    setBanner('');
    try {
      await disconnectMyIntegration(kind, apiKey);
      if (kind === 'notion') {
        setNotionToken('');
        setNotionDataSourceId('');
      }
      await load();
      setBanner(`${kind === 'calendar' ? 'Google Calendar' : kind === 'gmail' ? 'Gmail' : 'Notion'} disconnected.`);
    } catch (err) {
      setBanner(err instanceof ApiError ? `error: ${err.message}` : 'failed to disconnect');
    } finally {
      setBusy('');
    }
  }

  async function saveNotion(): Promise<void> {
    if (!notionToken.trim() && notionDataSourceId.trim() === (status?.notion.dataSourceId ?? '')) return;
    setBusy('notion-save');
    setBanner('');
    try {
      await setMyNotionIntegration(
        {
          token: notionToken.trim() || undefined,
          dataSourceId: notionDataSourceId.trim() || undefined,
        },
        apiKey,
      );
      setNotionToken('');
      await load();
      setBanner('Notion saved.');
    } catch (err) {
      setBanner(err instanceof ApiError ? `error: ${err.message}` : 'failed to save Notion');
    } finally {
      setBusy('');
    }
  }

  if (loadError) return <div className="error-banner">{loadError}</div>;
  if (!status) return <div className="status">Loading your connections…</div>;

  return (
    <>
      <fieldset>
        <legend>Gmail</legend>
        <p className="settings-intro">
          Read and label <em>your</em> mailbox. The token is stored against your account only, and
          no other member or admin screen can read or replace it.
        </p>
        {status.gmail.connected ? (
          <>
            <div className="status">Connected as <strong>{status.gmail.label ?? 'your Google account'}</strong>.</div>
            <Button onClick={() => void disconnect('gmail')} disabled={busy === 'gmail'}>
              Disconnect Gmail
            </Button>
          </>
        ) : (
          <>
            <Button onClick={() => void connect('gmail')} disabled={busy === 'gmail' || !status.googleAppConfigured}>
              Connect Gmail
            </Button>
            {!status.googleAppConfigured && (
              <div className="status">An admin needs to set the Google OAuth client id first.</div>
            )}
          </>
        )}
      </fieldset>

      <fieldset>
        <legend>Google Calendar</legend>
        <p className="settings-intro">
          Two-way sync between <em>your</em> Google Calendar and your Dibbler calendar. Nobody
          else&rsquo;s events are pushed to your account, and yours are not pushed to theirs.
        </p>
        {status.calendar.connected ? (
          <>
            <div className="status">Connected (calendar: <strong>{status.calendar.calendarId}</strong>).</div>
            <Button onClick={() => void disconnect('calendar')} disabled={busy === 'calendar'}>
              Disconnect Google Calendar
            </Button>
          </>
        ) : (
          <>
            <Button onClick={() => void connect('calendar')} disabled={busy === 'calendar' || !status.googleAppConfigured}>
              Connect Google Calendar
            </Button>
            {!status.googleAppConfigured && (
              <div className="status">An admin needs to set the Google OAuth client id first.</div>
            )}
          </>
        )}
      </fieldset>

      {notionEnabled ? (
      <fieldset>
        <legend>Notion</legend>
        <p className="settings-intro">
          Your own Notion integration token and Lists data source. This is personal: your lists
          sync to your workspace, not to an install database.
        </p>
        <label>
          Data source id
          <br />
          <Input
            value={notionDataSourceId}
            onChange={(event) => setNotionDataSourceId(event.target.value)}
            placeholder="the data source your Lists sync to"
          />
        </label>
        <br />
        <label>
          Integration token {status.notion.connected && <span className="status">(connected — paste a new one to replace)</span>}
          <br />
          <Input
            type="password"
            value={notionToken}
            onChange={(event) => setNotionToken(event.target.value)}
            placeholder={status.notion.connected ? '••••••••' : 'secret_…'}
          />
        </label>{' '}
        <Button onClick={() => void saveNotion()} disabled={busy === 'notion-save'}>
          Save Notion
        </Button>{' '}
        {status.notion.connected && (
          <Button onClick={() => void disconnect('notion')} disabled={busy === 'notion'}>
            Disconnect Notion
          </Button>
        )}
      </fieldset>
      ) : (
        <fieldset>
          <legend>Notion</legend>
          <p className="settings-intro">
            Notion sync is turned off for the deployment. An admin can enable it in Settings →
            Workspace → Plugins.
          </p>
        </fieldset>
      )}

      {banner && <div className="status">{banner}</div>}
    </>
  );
}

/**
 * @file plugins/google-drive/ui/DriveExtensionPanel.tsx
 * @stamp 2026-11-22
 * @architectural-role Stateful Owner — the Google Drive Extensions entry
 * @description
 * The one place a member connects their Drive, sees how much of it is full, and decides whether
 * chat may change it. The connection itself is core's per-member OAuth flow (`/v1/me/integrations/
 * drive`), so the panel never sees a token — only whether this member is connected and, once a
 * call succeeds, which account it is.
 *
 * The storage report comes from the package's own `/v1/google-drive/overview`: quota, the largest
 * files, and the write switch in one read. It is refreshed on open and after every change, because
 * a stale "3 GB used" is worse than none.
 *
 * @api-declaration
 * DriveExtensionPanel — props: apiKey, active
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via clientDrive, browser history, a Google redirect)
 *     state_ownership: [the loaded overview, busy flag, banner and error]
 *     external_io:     [HTTP; navigates the tab to Google's consent screen]
 */

import { useCallback, useEffect, useState } from 'react';
import { Button, confirmDialog } from '@dibbler/frontend/ui';
import {
  disconnectDrive,
  getDriveAuthUrl,
  getDriveOverview,
  setDriveWriteEnabled,
  type DriveOverview,
} from './clientDrive';
import './DriveExtensionPanel.css';

interface DriveExtensionPanelProps {
  apiKey: string | null;
  /** False while another tab is showing, so a hidden panel never starts a request. */
  active: boolean;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'unlimited';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[index]}`;
}

export default function DriveExtensionPanel({ apiKey, active }: DriveExtensionPanelProps) {
  const [overview, setOverview] = useState<DriveOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setOverview(await getDriveOverview(apiKey));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'could not load Google Drive');
    } finally {
      setLoading(false);
    }
  }, [apiKey]);

  useEffect(() => {
    if (!active) return;
    void load();
  }, [active, load]);

  // Google redirects back to / with a one-shot flag. Read and strip it the first time the panel
  // is shown after the round trip, then refresh so the panel reflects the new connection.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('google_drive');
    if (!result) return;
    if (result === 'connected') setBanner('Google Drive connected.');
    else if (result === 'denied') setBanner('Google Drive connection cancelled — consent was not granted.');
    else setBanner('Google Drive connection failed — check the orchestrator logs.');
    params.delete('google_drive');
    const query = params.toString();
    window.history.replaceState({}, '', query ? `?${query}` : window.location.pathname);
    if (active) void load();
  }, [active, load]);

  async function connect(): Promise<void> {
    setBusy('connect');
    setBanner('');
    try {
      const url = await getDriveAuthUrl(apiKey);
      // Same tab: Google redirects back here, and the effect above reports the outcome.
      window.location.href = url;
    } catch (err) {
      setBanner(err instanceof Error ? `error: ${err.message}` : 'failed to start the connection');
      setBusy('');
    }
  }

  async function disconnect(): Promise<void> {
    const ok = await confirmDialog({
      title: 'Disconnect Google Drive?',
      body: 'Chat will stop being able to read or change this drive until you connect it again. Nothing in Drive is deleted.',
      confirmLabel: 'Disconnect',
      danger: true,
    });
    if (!ok) return;
    setBusy('disconnect');
    setBanner('');
    try {
      await disconnectDrive(apiKey);
      await load();
      setBanner('Google Drive disconnected.');
    } catch (err) {
      setBanner(err instanceof Error ? `error: ${err.message}` : 'failed to disconnect');
    } finally {
      setBusy('');
    }
  }

  async function toggleWrite(next: boolean): Promise<void> {
    setBusy('write');
    setBanner('');
    try {
      const writeEnabled = await setDriveWriteEnabled(apiKey, next);
      setOverview((current) => (current ? { ...current, writeEnabled } : current));
    } catch (err) {
      setBanner(err instanceof Error ? `error: ${err.message}` : 'failed to save the switch');
    } finally {
      setBusy('');
    }
  }

  if (!active) return null;

  return (
    <section className="drive-panel">
      <p className="drive-panel__intro">
        Connect your own Google Drive to let chat report storage, find and read files, and — only
        when you allow it — upload, move, trash, delete and share. Your grant is stored per member;
        no one else in the deployment can read your Drive through their account.
      </p>

      {banner && <p className="drive-panel__banner">{banner}</p>}
      {loading && !overview && <p className="drive-panel__muted">Loading…</p>}
      {error && <p className="drive-panel__error">{error}</p>}

      {overview && !overview.connected && (
        <div className="drive-panel__disconnected">
          <p className="drive-panel__muted">No Google Drive is connected for this account.</p>
          <Button onClick={() => void connect()} disabled={busy !== ''}>
            {busy === 'connect' ? 'Opening Google…' : 'Connect Google Drive'}
          </Button>
        </div>
      )}

      {overview && overview.connected && (
        <>
          <div className="drive-panel__account">
            <span>
              Connected as{' '}
              <strong>{overview.account?.emailAddress ?? overview.account?.displayName ?? 'your Google account'}</strong>
            </span>
            <Button size="sm" onClick={() => void disconnect()} disabled={busy !== ''}>
              Disconnect
            </Button>
          </div>

          {overview.quota && (
            <div className="drive-quota">
              <div className="drive-quota__headline">
                <strong>{formatBytes(overview.quota.usage)}</strong>
                <span> of {formatBytes(overview.quota.limit)} used</span>
              </div>
              {overview.quota.limit !== null && overview.usedPercent !== null && overview.usedPercent !== undefined && (
                <div
                  className="drive-quota__bar"
                  role="progressbar"
                  aria-valuenow={overview.usedPercent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <span style={{ width: `${Math.min(overview.usedPercent, 100)}%` }} />
                </div>
              )}
              <div className="drive-quota__meta">
                <span>{formatBytes(overview.quota.usageInDrive)} in Drive</span>
                <span>{formatBytes(overview.quota.usageInDriveTrash)} in trash</span>
                {overview.usedPercent !== null && overview.usedPercent !== undefined && (
                  <span>{overview.usedPercent}% of the plan</span>
                )}
              </div>
            </div>
          )}

          <label className="drive-panel__toggle">
            <input
              type="checkbox"
              checked={overview.writeEnabled}
              disabled={busy !== ''}
              onChange={(event) => void toggleWrite(event.target.checked)}
            />
            <span>
              <strong>Allow changes</strong> — upload, move, rename, trash, delete and share. Reads
              work without this.
            </span>
          </label>

          {overview.largestFilesError && (
            <p className="drive-panel__error">Largest files unavailable: {overview.largestFilesError}</p>
          )}
          {overview.largestFiles && overview.largestFiles.length > 0 && (
            <div className="drive-panel__largest">
              <h4>Largest files</h4>
              <ul>
                {overview.largestFiles.map((file) => (
                  <li key={file.id}>
                    {file.webViewLink ? (
                      <a href={file.webViewLink} target="_blank" rel="noreferrer">
                        {file.name}
                      </a>
                    ) : (
                      <span>{file.name}</span>
                    )}
                    <span className="drive-panel__size">{formatBytes(file.sizeBytes)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}

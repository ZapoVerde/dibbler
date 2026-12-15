/**
 * @file frontend/src/components/settings/GithubSettingsPanel.tsx
 * @stamp 2026-10-31
 * @architectural-role Stateful Owner — the GitHub connection fieldset in Settings → Integrations
 * @description
 * Connects the *current user's* GitHub account, unlike every other integration in this panel,
 * which is deployment-wide. The token is therefore sent with the deployment API key (the identity
 * authenticate() resolves to a user_id), not the admin key — under Cloudflare Access both are
 * simply the Access identity, and under key mode App.tsx passes the stored shared key down.
 * Once connected, the server reports only the GitHub login and update time; the token itself is
 * write-only and can be replaced or disconnected here. The same panel carries the per-user "Allow
 * writes" switch, off by default, because a PAT can be used for reads without granting the tools
 * permission to mutate the repositories it can see.
 *
 * @api-declaration GithubSettingsPanel — props: apiKey.
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client)
 *     state_ownership: [loaded credential status, token draft, busy/message/error]
 *     external_io:     [HTTP]
 */
import { useEffect, useState } from 'react';
import {
  ApiError,
  deleteGithubCredential,
  getGithubCredential,
  setGithubCredential,
  setGithubWriteEnabled,
} from '../../api/client';
import type { GithubCredentialStatus } from '../../api/types';
import { Button, Input } from '../../ui';

interface GithubSettingsPanelProps {
  apiKey: string | null;
}

export default function GithubSettingsPanel({ apiKey }: GithubSettingsPanelProps) {
  const [status, setStatus] = useState<GithubCredentialStatus | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [writeBusy, setWriteBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    getGithubCredential(apiKey)
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'failed to load the GitHub connection');
      });
    return () => {
      cancelled = true;
    };
  }, [apiKey]);

  async function connect() {
    const value = token.trim();
    if (!value) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const next = await setGithubCredential(value, apiKey);
      setStatus(next);
      setToken('');
      setMessage(`Connected as ${next.label ?? 'this GitHub account'}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to connect GitHub');
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    setMessage('');
    setError('');
    try {
      setStatus(await deleteGithubCredential(apiKey));
      setMessage('GitHub disconnected for this account.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to disconnect GitHub');
    } finally {
      setBusy(false);
    }
  }

  async function toggleWrites(enabled: boolean) {
    setWriteBusy(true);
    setMessage('');
    setError('');
    try {
      const next = await setGithubWriteEnabled(enabled, apiKey);
      setStatus((prev) => (prev ? { ...prev, writeEnabled: next.writeEnabled } : prev));
      setMessage(next.writeEnabled ? 'GitHub writes enabled.' : 'GitHub writes disabled.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to change the GitHub write setting');
    } finally {
      setWriteBusy(false);
    }
  }

  return (
    <fieldset>
      <legend>GitHub</legend>
      <p className="settings-intro">
        Connect your own GitHub account so chat can search repositories, issues, pull requests,
        commits, and file contents. This is per-user — other workspace members never see your
        token or its access. Use a personal access token with the scopes you want Dibbler to
        have: `repo` for a classic token (plus `workflow` for Actions dispatch and `delete_repo`
        for repository deletion), or the equivalent Contents/Issues/Pull requests/Actions
        permissions on a fine-grained token. The token is stored encrypted and never shown again.
      </p>
      {status?.configured && (
        <div className="status">
          Connected as <strong>{status.label ?? 'a GitHub account'}</strong>
          {status.updatedAt ? ` — token updated ${new Date(status.updatedAt).toLocaleString()}` : ''}.
        </div>
      )}
      <label>
        <input
          type="checkbox"
          checked={status?.writeEnabled ?? false}
          disabled={writeBusy || !status?.configured}
          onChange={(e) => toggleWrites(e.target.checked)}
        />{' '}
        Allow writes
      </label>
      <p className="settings-intro">
        Off by default. When on, chat can also create and update issues, comment, open, review,
        and merge pull requests, create and delete branches, commit and delete files, publish
        releases, dispatch workflows, and create, update, or delete repositories. The token's own
        permissions are the final limit — a read-only token will still be refused by GitHub.
      </p>
      <label>
        {status?.configured ? 'Replace personal access token' : 'Personal access token'}
        <br />
        <Input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="ghp_… or github_pat_…"
        />
      </label>
      <br />
      <Button onClick={connect} disabled={busy || !token.trim()}>
        {status?.configured ? 'Replace token' : 'Connect GitHub'}
      </Button>
      {status?.configured && (
        <>
          {' '}
          <Button onClick={disconnect} disabled={busy}>
            Disconnect
          </Button>
        </>
      )}
      {message && <div className="status">{message}</div>}
      {error && <div className="error-banner">{error}</div>}
    </fieldset>
  );
}

/**
 * @file frontend/src/components/settings/MySettingsPanel.tsx
 * @stamp 2026-11-07
 * @architectural-role Stateful Owner — the per-member Settings tab
 * @description
 * The one Settings surface every authenticated member owns, regardless of admin status. It holds
 * only things that belong to the person: display name, the GitHub connection (already per-user,
 * RLS-scoped server-side), and the local theme preference. Everything deployment-wide stays in the
 * admin tabs, which this panel deliberately does not reach for.
 *
 * The sign-in email is shown, not edited. It is the `users.email` value Cloudflare Access resolves
 * against and the Users tab pushes to the edge, so changing it is an administrative act; offering
 * it here would let someone rewrite their own admission mapping.
 *
 * Loads its own data with the deployment API key (or the Access identity when there is no key),
 * never the admin key — /v1/me is user-scoped by the server.
 *
 * @api-declaration MySettingsPanel — props: apiKey, theme, onToggleTheme.
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client)
 *     state_ownership: [profile draft, saved-name, status lines]
 *     external_io:     [HTTP]
 */
import { useEffect, useState } from 'react';
import { ApiError, getMe, updateMyName } from '../../api/client';
import { Button, Input } from '../../ui';
import GithubSettingsPanel from './GithubSettingsPanel';
import MyIntegrationsPanel from './MyIntegrationsPanel';
import type { PluginMenuItem } from '../../lib/viewRegistry';
import WhatsappSettingsPanel from './WhatsappSettingsPanel';

interface MySettingsPanelProps {
  apiKey: string | null;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  /** Passed straight through to the integrations panel, which gates the Notion form on it. */
  plugins: readonly PluginMenuItem[];
}

const MAX_NAME_LENGTH = 120;

export default function MySettingsPanel({ apiKey, theme, onToggleTheme, plugins }: MySettingsPanelProps) {
  const [name, setName] = useState('');
  const [savedName, setSavedName] = useState('');
  const [email, setEmail] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    getMe(apiKey)
      .then((profile) => {
        if (cancelled) return;
        setName(profile.name);
        setSavedName(profile.name);
        setEmail(profile.email);
      })
      .catch((error) => {
        if (cancelled) return;
        setLoadError(error instanceof ApiError ? error.message : 'failed to load your settings');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [apiKey]);

  async function save() {
    setStatus('');
    setSaving(true);
    try {
      const updated = await updateMyName(name.trim(), apiKey);
      setName(updated.name);
      setSavedName(updated.name);
      setStatus('Saved.');
    } catch (error) {
      setStatus(error instanceof ApiError ? `error: ${error.message}` : 'failed to save');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <div className="status">Loading your settings…</div>;
  if (loadError) return <div className="error-banner">{loadError}</div>;

  const unchanged = name.trim() === savedName || !name.trim();

  return (
    <>
      <fieldset>
        <legend>Account</legend>
        <label>
          Display name
          <br />
          <Input
            value={name}
            maxLength={MAX_NAME_LENGTH}
            onChange={(event) => setName(event.target.value)}
          />
        </label>{' '}
        <Button onClick={save} disabled={saving || unchanged}>
          {saving ? 'Saving…' : 'Save name'}
        </Button>
        <div className="status">
          {email
            ? <>Signed in as <strong>{email}</strong> through Cloudflare Access.</>
            : <>Signed in with an install API key. Ask an admin to add your Google address on
                Settings → Users if you would rather sign in through Cloudflare Access.</>}
        </div>
        {status && <div className="status">{status}</div>}
      </fieldset>

      <fieldset>
        <legend>Appearance</legend>
        <Button onClick={onToggleTheme}>
          {theme === 'dark' ? '☀ Switch to light mode' : '☾ Switch to dark mode'}
        </Button>
      </fieldset>

      <GithubSettingsPanel apiKey={apiKey} />
      <WhatsappSettingsPanel apiKey={apiKey} />
      <MyIntegrationsPanel apiKey={apiKey} plugins={plugins} />
    </>
  );
}

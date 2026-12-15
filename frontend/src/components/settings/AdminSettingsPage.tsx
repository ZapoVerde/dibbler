/**
 * @file frontend/src/components/settings/AdminSettingsPage.tsx
 * @stamp 2026-10-28
 * @architectural-role Orchestrator — mounts the shared admin unlock gate around the Settings page
 * @description
 * The Settings page has two outer states: a brief probe, then either the admin-key form or the
 * page itself. This component owns that shell so the page renders only its own tabs and fields.
 * The app's ViewTitleBar already names the page, so there is deliberately no second h1 here.
 *
 * @api-declaration AdminSettingsPage — props: attemptLoad, children(adminKey).
 * @contract
 *   assertions:
 *     purity:          impure (mounts useAdminUnlock, which calls attemptLoad)
 *     state_ownership: []
 *     external_io:     []
 */
import type { ReactNode } from 'react';
import { useAdminUnlock, type AdminAttemptResult } from '../../hooks/useAdminUnlock';
import { Button, Input } from '../../ui';
import './AdminSettingsPage.css';

interface AdminSettingsPageProps {
  attemptLoad: (key: string | null) => Promise<AdminAttemptResult>;
  children: (adminKey: string | null) => ReactNode;
}

export default function AdminSettingsPage({ attemptLoad, children }: AdminSettingsPageProps) {
  const { adminKey, setAdminKey, checking, unlocked, loadError, load } = useAdminUnlock(attemptLoad);

  if (checking) {
    return <div className="settings-view" aria-busy="true" />;
  }

  if (!unlocked) {
    return (
      <div className="settings-view">
        <label>
          Admin API key
          <br />
          <Input type="password" value={adminKey} onChange={(e) => setAdminKey(e.target.value)} />
        </label>
        <br />
        <Button onClick={load}>Load</Button>
        {loadError && <div className="error-banner">{loadError}</div>}
      </div>
    );
  }

  return <div className="settings-view">{children(adminKey)}</div>;
}

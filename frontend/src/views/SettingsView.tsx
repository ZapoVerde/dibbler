/**
 * @file frontend/src/views/SettingsView.tsx
 * @stamp 2026-11-07
 * @architectural-role Orchestrator — the Settings page shell
 * @description
 * One Settings app tab with two layers. "My settings" belongs to every authenticated member and
 * needs no admin key. The deployment tabs (Household, Users, Connections, Chat Memory,
 * Integrations) are shown to a member who may administer, and each still passes through the admin
 * unlock gate — the UI only decides what to offer; the server re-checks every admin request.
 *
 * The deployment block stays mounted once revealed (hidden with the `hidden` attribute while My
 * settings is showing) so a half-filled form survives a look at the other tab, matching how the
 * page worked when every tab was admin-only.
 *
 * A member who is not an admin still gets one deliberate way in: "Administer workspace" reveals
 * the tabs and the key form, which is the static break-glass door. Without it, an install that
 * mis-set its flags would have no path from the UI back in.
 *
 * @api-declaration SettingsView — props: theme, onToggleTheme, apiKey, isAdmin. Default export.
 * @contract
 *   assertions:
 *     purity:          impure (mounts the shared admin unlock gate)
 *     state_ownership: [active settings tab, whether the deployment tabs are shown]
 *     external_io:     []
 */
import { useEffect, useState } from 'react';
import { adminGetTimezone } from '../api/client';
import AdminSettingsPage from '../components/settings/AdminSettingsPage';
import ChatMemoryPanel from '../components/settings/ChatMemoryPanel';
import ConnectionsPanel from '../components/settings/ConnectionsPanel';
import WorkspaceSettingsPanel from '../components/settings/WorkspaceSettingsPanel';
import IntegrationsPanel from '../components/settings/IntegrationsPanel';
import MySettingsPanel from '../components/settings/MySettingsPanel';
import type { PluginMenuItem } from '../lib/viewRegistry';
import PluginsPanel from '../components/settings/PluginsPanel';
import {
  SettingsTabPanel,
  SettingsTabs,
  settingsSections,
  type SettingsSection,
} from '../components/settings/SettingsTabs';
import UsersPanel from '../components/settings/UsersPanel';
import { Button } from '../ui';
import type { AdminAttemptResult } from '../hooks/useAdminUnlock';

interface SettingsViewProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  /** The deployment API key (null under Access SSO) — My settings and the per-user GitHub panel
   *  need it because their routes authenticate as a member, not as the admin. */
  apiKey: string | null;
  /** whoami's effective admin answer. A display hint only: the server re-checks every admin route. */
  isAdmin: boolean;
  /** The member-facing catalogue. My settings needs it because one of its connections (Notion) is
   *  a package's feature, so the form is gated on whether that package loaded. */
  plugins: readonly PluginMenuItem[];
}

export default function SettingsView({ theme, onToggleTheme, apiKey, isAdmin, plugins }: SettingsViewProps) {
  const [active, setActive] = useState<SettingsSection>('me');
  const [showHousehold, setShowHousehold] = useState(isAdmin);

  // whoami resolves after first paint; an admin who opens Settings before it lands still gets the
  // household tabs. Once shown they stay shown — the break-glass door is deliberately sticky.
  useEffect(() => {
    if (isAdmin) setShowHousehold(true);
  }, [isAdmin]);

  // The deployment shell only needs to prove the key; each panel loads its own data once unlocked.
  async function attemptLoad(key: string | null): Promise<AdminAttemptResult> {
    try {
      await adminGetTimezone(key);
      return { ok: true };
    } catch (error) {
      return { ok: false, error };
    }
  }

  function openHousehold() {
    setShowHousehold(true);
    setActive('settings');
  }

  return (
    <>
      <SettingsTabs sections={settingsSections(showHousehold)} active={active} onSelect={setActive} />

      <SettingsTabPanel id="me" active={active}>
        <div className="settings-view">
          <MySettingsPanel apiKey={apiKey} theme={theme} onToggleTheme={onToggleTheme} plugins={plugins} />
        </div>
      </SettingsTabPanel>

      {showHousehold ? (
        <div hidden={active === 'me'}>
          <AdminSettingsPage attemptLoad={attemptLoad}>
            {(adminKey) => (
              <>
                <SettingsTabPanel id="settings" active={active}>
                  <WorkspaceSettingsPanel adminKey={adminKey} apiKey={apiKey} />
                </SettingsTabPanel>
                <SettingsTabPanel id="users" active={active}>
                  <UsersPanel adminKey={adminKey} />
                </SettingsTabPanel>
                <SettingsTabPanel id="connections" active={active}>
                  <ConnectionsPanel adminKey={adminKey} />
                </SettingsTabPanel>
                <SettingsTabPanel id="memory" active={active}>
                  <ChatMemoryPanel adminKey={adminKey} />
                </SettingsTabPanel>
                <SettingsTabPanel id="integrations" active={active}>
                  <IntegrationsPanel adminKey={adminKey} />
                </SettingsTabPanel>
                <SettingsTabPanel id="plugins" active={active}>
                  <PluginsPanel adminKey={adminKey} />
                </SettingsTabPanel>
              </>
            )}
          </AdminSettingsPage>
        </div>
      ) : (
        <div className="settings-view">
          <p className="status">
            Members, credentials, AI connections and integrations are administered here by an admin.
          </p>
          <Button onClick={openHousehold}>Administer workspace</Button>
        </div>
      )}
    </>
  );
}

/**
 * @file frontend/src/components/settings/users/CloudflareAccessConfigSection.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — the Cloudflare Access id fieldset
 * @description
 * The account/application/policy id fields, the token-configured line and the Save button, split
 * out of UsersPanel.tsx along the form seam. The ids and their setters, the saved config, the
 * dirty flag and the save handler all come from the panel; this file only draws them. The API
 * token itself is never a field here — it is write-only and lives in provider credentials. It
 * performs no IO and holds no state.
 *
 * @api-declaration
 *   CloudflareAccessConfigSection — props: accountId, setAccountId, appId, setAppId, policyId,
 *   setPolicyId, config, configDirty, saveConfig, configStatus. Renders the config fieldset.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { AccessConfig } from '../../../api/types';
import { Button, Input } from '../../../ui';

interface CloudflareAccessConfigSectionProps {
  accountId: string;
  setAccountId: (value: string) => void;
  appId: string;
  setAppId: (value: string) => void;
  policyId: string;
  setPolicyId: (value: string) => void;
  config: AccessConfig | null;
  configDirty: boolean;
  saveConfig: () => void;
  configStatus: string;
}

export function CloudflareAccessConfigSection({
  accountId,
  setAccountId,
  appId,
  setAppId,
  policyId,
  setPolicyId,
  config,
  configDirty,
  saveConfig,
  configStatus,
}: CloudflareAccessConfigSectionProps) {
  return (
    <fieldset>
      <legend>Cloudflare Access</legend>
      <p className="status">
        Where the sync pushes the allowlist. The account, application and policy ids are not
        secrets, so they are shown and editable here. The API token is a secret: set it in
        Workspace → provider credentials as <code>cloudflare_access_api_token</code> — it is
        write-only and never shown again.
      </p>
      <label>
        Account id
        <br />
        <Input value={accountId} onChange={(e) => setAccountId(e.target.value)} placeholder="023e105f…" />
      </label>
      <br />
      <label>
        Access application id
        <br />
        <Input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="0f2b…" />
      </label>
      <br />
      <label>
        Access policy id
        <br />
        <Input value={policyId} onChange={(e) => setPolicyId(e.target.value)} placeholder="9d1c…" />
      </label>
      <br />
      <p className="status">
        API token: {config?.tokenConfigured ? 'configured' : 'not set'}
      </p>
      <Button onClick={saveConfig} disabled={!configDirty}>
        Save Cloudflare settings
      </Button>
      <div className="status">{configStatus}</div>
    </fieldset>
  );
}

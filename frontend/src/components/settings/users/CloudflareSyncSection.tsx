/**
 * @file frontend/src/components/settings/users/CloudflareSyncSection.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — the Sync to Cloudflare fieldset
 * @description
 * The Access diff and its Apply button, split out of UsersPanel.tsx along the sync seam. Which
 * form the section takes — not configured, not manageable, or a pending add/remove list — is read
 * from the report passed in; the status line and apply handler come from the panel. It performs no
 * IO and holds no state.
 *
 * @api-declaration
 *   CloudflareSyncSection — props: sync, syncStatus, syncing, applySync. Renders the sync
 *   fieldset, including the not-configured and not-manageable explanations.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { AccessSyncReport } from '../../../api/types';
import { Button } from '../../../ui';
import { syncPendingCount, syncSummary } from './usersFormat';

interface CloudflareSyncSectionProps {
  sync: AccessSyncReport | null;
  syncStatus: string;
  syncing: boolean;
  applySync: () => void;
}

export function CloudflareSyncSection({
  sync,
  syncStatus,
  syncing,
  applySync,
}: CloudflareSyncSectionProps) {
  const syncPending = syncPendingCount(sync);
  return (
    <fieldset>
      <legend>Sync to Cloudflare</legend>
      <p className="status">
        Cloudflare Access is the gate: it decides who may reach Dibbler at all. This compares the
        members&rsquo; emails above with that Access policy&rsquo;s allowlist. Nothing is changed
        until you press Apply.
      </p>
      {!sync || !sync.configured ? (
        <p className="status">{sync?.reason ?? 'Cloudflare Access sync is not configured.'}</p>
      ) : !sync.manageable ? (
        <p className="status">{sync.reason}</p>
      ) : (
        <>
          <p className="status">
            {syncSummary(sync)}
          </p>
          {sync.add.length > 0 && (
            <p className="status">
              Add: {sync.add.join(', ')}
            </p>
          )}
          {sync.remove.length > 0 && (
            <p className="status">
              Remove: {sync.remove.join(', ')}
            </p>
          )}
          <Button onClick={applySync} disabled={syncing || syncPending === 0}>
            {syncing ? 'Applying…' : 'Apply to Cloudflare'}
          </Button>
        </>
      )}
      <div className="status">{syncStatus}</div>
    </fieldset>
  );
}

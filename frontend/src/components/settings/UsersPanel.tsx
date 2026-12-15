/**
 * @file frontend/src/components/settings/UsersPanel.tsx
 * @stamp 2026-11-10
 * @architectural-role Stateful Owner — workspace membership (Settings → Users)
 * @description
 * The whole Users tab: who is a member, who is an admin, who may see the private sections, and the
 * explicit "Sync to Cloudflare" action that keeps the Access policy's email allowlist in step with
 * this list.
 *
 * Three things the copy has to carry, because the panel cannot enforce them itself:
 *   - An email alone is not access. Cloudflare has to admit the address at the edge; Dibbler only
 *     decides which member that identity resolves to. Adding someone here and expecting sign-in to
 *     work is the predictable first mistake, so it is stated next to the field and in the result
 *     line.
 *   - "Remove" revokes the sign-in mapping and nothing else. The member's notes, chats and history
 *     stay, because deleting a real member's row would fail against the data they own anyway.
 *   - While nobody is an admin, everybody is. The panel says so rather than presenting a table of
 *     unchecked boxes as if a restriction were already in force.
 *
 * The sync is a two-step: load the diff, then one click to apply. That is deliberate — a policy PUT
 * replaces the whole Cloudflare policy on the application Dibbler itself sits behind, so a mistake
 * here can lock every member out, including whoever is trying to fix it.
 *
 * This file owns the state and the calls; the four regions it used to inline are drawn by the
 * Pure Presentation components beside it under users/, and their labels/derivations live in
 * usersFormat.ts (docs/conventions.md, principles.md §10).
 *
 * @api-declaration UsersPanel — props: adminKey.
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client)
 *     state_ownership: [member list, add-form drafts, per-row busy state, status lines, sync report]
 *     external_io:     [HTTP]
 */
import { useCallback, useEffect, useState } from 'react';
import {
  adminApplyAccessSync,
  adminCreateUser,
  adminGetAccessConfig,
  adminGetAccessSync,
  adminListUsers,
  adminRevokeUserAccess,
  adminSetAccessConfig,
  adminUpdateUser,
} from '../../api/client';
import type { AccessConfig, AccessSyncReport, UserSummary } from '../../api/types';
import { AddMemberForm } from './users/AddMemberForm';
import { CloudflareAccessConfigSection } from './users/CloudflareAccessConfigSection';
import { CloudflareSyncSection } from './users/CloudflareSyncSection';
import { UserRow } from './users/UserRow';
import {
  applySyncStatus,
  errorText,
  isConfigDirty,
  openUntilConfigured as isOpenUntilConfigured,
} from './users/usersFormat';

interface UsersPanelProps {
  adminKey: string | null;
}

export default function UsersPanel({ adminKey }: UsersPanelProps) {
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [openUntilConfigured, setOpenUntilConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [status, setStatus] = useState('');
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newIsAdmin, setNewIsAdmin] = useState(false);
  const [adding, setAdding] = useState(false);

  const [sync, setSync] = useState<AccessSyncReport | null>(null);
  const [syncStatus, setSyncStatus] = useState('');
  const [syncing, setSyncing] = useState(false);

  const [config, setConfig] = useState<AccessConfig | null>(null);
  const [accountId, setAccountId] = useState('');
  const [appId, setAppId] = useState('');
  const [policyId, setPolicyId] = useState('');
  const [configStatus, setConfigStatus] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [list, report, accessConfig] = await Promise.all([
        adminListUsers(adminKey),
        // A missing Cloudflare configuration is a normal state this panel explains, not a load
        // failure — so one rejected call must not blank the member list.
        adminGetAccessSync(adminKey).catch(() => null),
        adminGetAccessConfig(adminKey).catch(() => null),
      ]);
      setUsers(list.users);
      setOpenUntilConfigured(list.openUntilConfigured);
      setSync(report);
      setConfig(accessConfig);
      setAccountId(accessConfig?.accountId ?? '');
      setAppId(accessConfig?.appId ?? '');
      setPolicyId(accessConfig?.policyId ?? '');
    } catch (err) {
      setLoadError(errorText(err, 'failed to load workspace members'));
    } finally {
      setLoading(false);
    }
  }, [adminKey]);

  useEffect(() => {
    void load();
  }, [load]);

  function replaceUser(updated: UserSummary) {
    setUsers((current) => current.map((row) => (row.userId === updated.userId ? updated : row)));
  }

  async function patch(user: UserSummary, body: Parameters<typeof adminUpdateUser>[1], note: string) {
    setBusyUserId(user.userId);
    setStatus('');
    try {
      const updated = await adminUpdateUser(user.userId, body, adminKey);
      // Recompute open mode from the list as it will be after this patch, not from the closure's
      // snapshot — granting the last admin must flip the banner in the same render.
      const nextUsers = users.map((row) => (row.userId === updated.userId ? updated : row));
      setUsers(nextUsers);
      setOpenUntilConfigured(isOpenUntilConfigured(nextUsers));
      setStatus(note);
      // An email change alters the desired Access set, so the diff is stale until reloaded.
      setSync(await adminGetAccessSync(adminKey).catch(() => sync));
    } catch (err) {
      setStatus(errorText(err, 'failed to update the member'));
    } finally {
      setBusyUserId(null);
    }
  }

  async function addMember() {
    setAdding(true);
    setStatus('');
    try {
      const result = await adminCreateUser(
        { name: newName, email: newEmail, isAdmin: newIsAdmin },
        adminKey,
      );
      const nextUsers = [...users, result.user];
      setUsers(nextUsers);
      setOpenUntilConfigured(isOpenUntilConfigured(nextUsers));
      setNewName('');
      setNewEmail('');
      setNewIsAdmin(false);
      setStatus(result.next);
      setSync(await adminGetAccessSync(adminKey).catch(() => sync));
    } catch (err) {
      setStatus(errorText(err, 'failed to add the member'));
    } finally {
      setAdding(false);
    }
  }

  async function revokeAccess(user: UserSummary) {
    setBusyUserId(user.userId);
    setStatus('');
    try {
      const result = await adminRevokeUserAccess(user.userId, adminKey);
      replaceUser(result.user);
      setStatus(result.note);
      setSync(await adminGetAccessSync(adminKey).catch(() => sync));
    } catch (err) {
      setStatus(errorText(err, 'failed to revoke access'));
    } finally {
      setBusyUserId(null);
    }
  }

  async function applySync() {
    setSyncing(true);
    setSyncStatus('');
    try {
      const report = await adminApplyAccessSync(adminKey);
      setSync(report);
      setSyncStatus(applySyncStatus(report));
      // Re-read the members so the per-row "synced" markers reflect the push.
      const list = await adminListUsers(adminKey);
      setUsers(list.users);
      setOpenUntilConfigured(list.openUntilConfigured);
    } catch (err) {
      setSyncStatus(errorText(err, 'the Cloudflare policy was not updated'));
    } finally {
      setSyncing(false);
    }
  }

  async function saveConfig() {
    setConfigStatus('');
    try {
      await adminSetAccessConfig({ accountId, appId, policyId }, adminKey);
      setConfig(await adminGetAccessConfig(adminKey));
      setSync(await adminGetAccessSync(adminKey).catch(() => sync));
      setConfigStatus('Saved. Used on the next sync — no restart needed.');
    } catch (err) {
      setConfigStatus(errorText(err, 'failed to save the Cloudflare settings'));
    }
  }

  if (loading) return <div className="status">Loading workspace members…</div>;
  if (loadError) return <div className="error-banner">{loadError}</div>;

  const configDirty = isConfigDirty(config, accountId, appId, policyId);

  return (
    <>
      <fieldset>
        <legend>Members</legend>
        <p className="status">
          {openUntilConfigured
            ? 'Nobody is marked as an admin, so every member can administer Dibbler and see deployment-wide usage. Mark one member as Admin to limit both to that set.'
            : 'Administration and the deployment-wide usage report are limited to the members marked Admin. Everyone still sees their own usage.'}
        </p>
        <table>
          <thead>
            <tr>
              <th>Member</th>
              <th>Sign-in email</th>
              <th>Admin</th>
              <th>Urge / Quotes</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <UserRow
                key={user.userId}
                user={user}
                openUntilConfigured={openUntilConfigured}
                busyUserId={busyUserId}
                patch={patch}
                revokeAccess={revokeAccess}
              />
            ))}
          </tbody>
        </table>
        <div className="status">{status}</div>
      </fieldset>

      <AddMemberForm
        newName={newName}
        setNewName={setNewName}
        newEmail={newEmail}
        setNewEmail={setNewEmail}
        newIsAdmin={newIsAdmin}
        setNewIsAdmin={setNewIsAdmin}
        adding={adding}
        addMember={addMember}
      />

      <CloudflareAccessConfigSection
        accountId={accountId}
        setAccountId={setAccountId}
        appId={appId}
        setAppId={setAppId}
        policyId={policyId}
        setPolicyId={setPolicyId}
        config={config}
        configDirty={configDirty}
        saveConfig={saveConfig}
        configStatus={configStatus}
      />

      <CloudflareSyncSection
        sync={sync}
        syncStatus={syncStatus}
        syncing={syncing}
        applySync={applySync}
      />
    </>
  );
}

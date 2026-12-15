/**
 * @file frontend/src/components/settings/users/usersFormat.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the labels and list derivations the Users panel renders
 * @description
 * Split out of UsersPanel.tsx to keep that file inside its size budget (docs/conventions.md,
 * principles.md §10) along the fault line its preamble implies: everything here turns a member,
 * a sync report or a draft into text or a boolean. No IO, no React, no state.
 *
 * The strings are moved verbatim from the panel's JSX and handlers, including the conditional
 * fragments, so the words the deployment reads do not change in the split. `errorText` stays here
 * rather than in the owner because it is a total function of the thrown value; the `ApiError`
 * import is a type/class reference and performs no request.
 *
 * @api-declaration
 * errorText(err, fallback) — the API's message for an ApiError, else the fallback.
 * openUntilConfigured(users) — true while no member is an admin.
 * syncPendingCount(sync) — the number of addresses the Access sync would add or remove.
 * isConfigDirty(config, accountId, appId, policyId) — whether the draft differs from the saved ids.
 * memberAccessSyncLabel(user) / memberAdminLabel(user, isOpen) /
 * memberPrivateSectionsLabel(user) — the three status cells of a member row.
 * adminToggleLabel(user) / adminToggleNote(user, isOpen) — the admin button and its status note.
 * privateSectionsToggleLabel(user) / privateSectionsToggleNote(user) — the Urge/Quotes button and
 * its status note.
 * syncSummary(sync) — the one-line description of the pending Access diff.
 * applySyncStatus(report) — the result line after a sync is applied.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */
import { ApiError } from '../../../api/client';
import type { AccessConfig, AccessSyncReport, UserSummary } from '../../../api/types';

export function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

export function openUntilConfigured(users: UserSummary[]): boolean {
  return !users.some((row) => row.isAdmin);
}

export function syncPendingCount(sync: AccessSyncReport | null): number {
  return (sync?.add.length ?? 0) + (sync?.remove.length ?? 0);
}

export function isConfigDirty(
  config: AccessConfig | null,
  accountId: string,
  appId: string,
  policyId: string,
): boolean {
  return config === null
    || accountId !== config.accountId
    || appId !== config.appId
    || policyId !== config.policyId;
}

export function memberAccessSyncLabel(user: UserSummary): string {
  return user.accessSyncedAt ? 'in the Cloudflare policy' : 'not yet pushed to Cloudflare';
}

export function memberAdminLabel(user: UserSummary, isOpen: boolean): string {
  return user.isAdmin ? 'admin' : isOpen ? 'yes (open)' : 'no';
}

export function memberPrivateSectionsLabel(user: UserSummary): string {
  return user.privateSections ? 'visible' : 'hidden';
}

export function adminToggleLabel(user: UserSummary): string {
  return user.isAdmin ? 'Remove admin' : 'Make admin';
}

export function adminToggleNote(user: UserSummary, isOpen: boolean): string {
  return user.isAdmin
    ? `${user.name} is no longer an admin.${isOpen ? '' : ' If that was the last admin, administration re-opens to everyone.'}`
    : `${user.name} can now administer Dibbler and see deployment-wide usage.`;
}

export function privateSectionsToggleLabel(user: UserSummary): string {
  return user.privateSections ? 'Hide Urge/Quotes' : 'Allow Urge/Quotes';
}

export function privateSectionsToggleNote(user: UserSummary): string {
  return user.privateSections
    ? `${user.name} can no longer open Urge/Quotes.`
    : `${user.name} can now open Urge/Quotes.`;
}

export function syncSummary(sync: AccessSyncReport): string {
  return syncPendingCount(sync) === 0
    ? 'The Cloudflare policy matches this list.'
    : `${sync.add.length} to add, ${sync.remove.length} to remove.`;
}

export function applySyncStatus(report: AccessSyncReport): string {
  return report.applied
    ? `Updated the Cloudflare policy (${report.synced} change${report.synced === 1 ? '' : 's'}).`
    : 'Cloudflare is already in step — nothing to push.';
}

/**
 * @file frontend/src/api/clientAdminUsers.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — usage reports, workspace members and Cloudflare Access sync
 * @description
 * The /v1/usage and /v1/admin/users + /v1/admin/access-* family. Usage is here because it is
 * member management's reporting view; the admin user routes are the ones that set the flags the
 * Usage page reads. All of it is either the caller's own report or static-admin-key gated.
 *
 * @api-declaration
 * getUsageReport, getToolUsageReport, getProviderLimitsReport, adminListUsers, adminCreateUser,
 * adminUpdateUser, adminRevokeUserAccess, adminGetAccessSync, adminApplyAccessSync,
 * adminGetAccessConfig, adminSetAccessConfig
 *
 * @contract
 *   assertions:
 *     purity:          impure — every function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

import { ApiError, authHeaders, jsonRequest, parseErrorBody } from './clientHttp';
import type {
  AccessConfig,
  AccessSyncReport,
  ProviderLimitsReport,
  ToolUsageReport,
  UsageKind,
  UsageReport,
  UsageScope,
  UserList,
  UserSummary,
} from './types';

/** GET /v1/usage — the authenticated caller's own llm_calls, aggregated. `days` null means all
 *  time; `kind` narrows every dimension (the per-kind tabs) and is omitted on the summary tab.
 *  `scope: 'household'` widens the report to every member and is rejected with 403 unless the
 *  caller is covered by users.is_admin — flagged for it, or nobody flagged yet. The Usage page
 *  only offers the toggle when /v1/whoami said so. */
export async function getUsageReport(
  apiKey: string | null,
  options: { days: number | null; kind?: UsageKind; scope?: UsageScope },
): Promise<UsageReport> {
  const params = new URLSearchParams();
  params.set('days', options.days === null ? 'all' : String(options.days));
  if (options.kind) params.set('kind', options.kind);
  if (options.scope === 'household') params.set('scope', 'household');
  return jsonRequest<UsageReport>(`/v1/usage?${params.toString()}`, apiKey);
}

export async function getToolUsageReport(
  apiKey: string | null,
  options: { days: number | null; scope?: UsageScope },
): Promise<ToolUsageReport> {
  const params = new URLSearchParams();
  params.set('days', options.days === null ? 'all' : String(options.days));
  if (options.scope === 'household') params.set('scope', 'household');
  return jsonRequest<ToolUsageReport>(`/v1/usage/tools?${params.toString()}`, apiKey);
}

/** GET /v1/usage/limits — every AI provider's remaining allowance, balance or cap, with where each
 *  one will land at its current pace. Deployment-wide and admin-only (one key per deployment, not one
 *  per member), so a 403 is the same "ask an admin" case the deployment report has. The report is
 *  cached upstream for a minute; `generatedAt` on the response says when it was actually read. */
export async function getProviderLimitsReport(apiKey: string | null): Promise<ProviderLimitsReport> {
  return jsonRequest<ProviderLimitsReport>('/v1/usage/limits', apiKey);
}

/** GET /v1/admin/users — every workspace member, plus whether administration is still open to
 *  everyone (nobody flagged as admin yet). Admin key, not users.is_admin: the panel that sets the
 *  flag must never depend on it, or flagging the wrong person would lock the panel itself. */
export async function adminListUsers(adminKey: string | null): Promise<UserList> {
  const res = await fetch('/v1/admin/users', { headers: authHeaders(adminKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return (await res.json()) as UserList;
}

/** POST /v1/admin/users — add a member. The email is the Cloudflare Access identity; adding it
 *  does NOT grant access by itself, so the response's `next` says what is still required. */
export async function adminCreateUser(
  input: { name: string; email?: string | null; isAdmin?: boolean; privateSections?: boolean },
  adminKey: string | null,
): Promise<{ user: UserSummary; next: string }> {
  const res = await fetch('/v1/admin/users', {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return (await res.json()) as { user: UserSummary; next: string };
}

/** POST /v1/admin/users/:id — partial patch of name/email/isAdmin/privateSections. */
export async function adminUpdateUser(
  userId: string,
  patch: { name?: string; email?: string | null; isAdmin?: boolean; privateSections?: boolean },
  adminKey: string | null,
): Promise<UserSummary> {
  const res = await fetch(`/v1/admin/users/${encodeURIComponent(userId)}`, {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  const body = (await res.json()) as { user: UserSummary };
  return body.user;
}

/** DELETE /v1/admin/users/:id/access — revoke the sign-in mapping. The member and everything they
 *  wrote are untouched; there is deliberately no delete-member route. */
export async function adminRevokeUserAccess(
  userId: string,
  adminKey: string | null,
): Promise<{ user: UserSummary; note: string }> {
  const res = await fetch(`/v1/admin/users/${encodeURIComponent(userId)}/access`, {
    method: 'DELETE',
    headers: authHeaders(adminKey),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return (await res.json()) as { user: UserSummary; note: string };
}

/** GET /v1/admin/access-sync — what a push to Cloudflare would change. Never writes. */
export async function adminGetAccessSync(adminKey: string | null): Promise<AccessSyncReport> {
  const res = await fetch('/v1/admin/access-sync', { headers: authHeaders(adminKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return (await res.json()) as AccessSyncReport;
}

/** POST /v1/admin/access-sync — apply the diff. Deliberately a separate action from saving a
 *  member: a policy PUT replaces the whole policy on the application Dibbler itself sits behind,
 *  so the destructive step is one visible click rather than a side effect. */
export async function adminApplyAccessSync(adminKey: string | null): Promise<AccessSyncReport> {
  const res = await fetch('/v1/admin/access-sync', {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return (await res.json()) as AccessSyncReport;
}

/** GET /v1/admin/access-config — the Cloudflare Access ids the sync targets, plus whether a token is
 *  stored. The token is write-only: it is set through adminSetCredential as
 *  `cloudflare_access_api_token`, never read back. */
export async function adminGetAccessConfig(adminKey: string | null): Promise<AccessConfig> {
  const res = await fetch('/v1/admin/access-config', { headers: authHeaders(adminKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return (await res.json()) as AccessConfig;
}

/** POST /v1/admin/access-config — save the three non-secret selectors. Live-read, no restart. */
export async function adminSetAccessConfig(
  input: { accountId?: string; appId?: string; policyId?: string },
  adminKey: string | null,
): Promise<void> {
  const res = await fetch('/v1/admin/access-config', {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
}

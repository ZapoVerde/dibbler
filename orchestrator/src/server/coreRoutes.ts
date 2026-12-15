/**
 * @file orchestrator/src/server/coreRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role IO Wrapper — the two identity/health reads the SPA makes before anything else
 * @description
 * GET /v1/whoami and GET /v1/timezone, plus the authenticated attachment-extract wrapper. These
 * three are the only routes left over after every domain family moved out, and they belong
 * together because they are what a freshly loaded page asks first: who am I, what is the deployment
 * timezone, and can I upload a file.
 *
 * whoami reports two readings, and they are deliberately different:
 * `isAdmin` is io/users.ts's effective answer (0097) — "flagged, or nobody is flagged yet" — the
 * household admin role. It decides whether the Settings page offers user management and whether
 * the Usage page offers its Household tab, with the same check re-run server-side on every
 * ?scope=household and every /v1/admin/* request so a stale reading can never widen access.
 * `flagged` is the literal private-sections flag (0097 split it off is_admin), with no
 * open-until-configured rule, because the private Urge/Quotes sections belong to that account
 * specifically: letting "nobody flagged" mean "everybody" would show them to every desktop on a
 * household that never flagged anyone. Both answer false on a failed lookup — an unavailable flag
 * should hide a tab, not lock the app.
 *
 * workspace_timezone is not a secret (principles.md §12) and every member already receives it
 * indirectly on every chat turn through the date-context system message. This route just gives the
 * frontend the same value directly, gated like /v1/chats rather than requiring the admin key.
 *
 * @api-declaration
 * handleWhoAmI(req, res, deps) — GET /v1/whoami
 * handleWorkspaceTimezoneGet(req, res, deps) — GET /v1/timezone
 * handleAttachmentExtract(req, res, deps) — POST /v1/attachments/extract
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres read, request body read, HTTP response)
 *     state_ownership: []
 *     external_io:     [Postgres, inbound HTTP]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AccessIdentityResolver } from '../io/accessIdentity.js';
import type { OrchestratorSettingsStore } from '../io/orchestratorSettings.js';
import type { PostgresClient } from '../io/postgres.js';
import { isAdminIn, hasPrivateSectionsIn } from '../io/users.js';
import { getWorkspaceTimezone } from './adminServer.js';
import { extractAttachmentUpload } from './handleUploadAttachment.js';
import { authenticate, sendJson } from './httpUtils.js';
import type { ApiKeyStore } from './apiKeyStore.js';

export interface CoreRouteDeps {
  db: PostgresClient;
  apiKeys: ApiKeyStore;
  accessIdentity: AccessIdentityResolver;
  settings: OrchestratorSettingsStore;
  /** Whether backup/'s R2 credentials are real — surfaced so the frontend can warn when offsite
   *  backup isn't actually running rather than failing silently. */
  backupConfigured: boolean;
}

export async function handleWhoAmI(
  req: IncomingMessage,
  res: ServerResponse,
  deps: CoreRouteDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'not authenticated' });
    return;
  }
  // isAdmin is the effective answer from io/users.ts (0097): "flagged, or nobody is flagged yet".
  // It is not this route's admin-key check. The frontend uses it to decide whether to offer the
  // Settings page's user management and the Usage page's Household tab; the same check is re-run
  // server-side on every admin route and every ?scope=household request, so a stale reading here
  // can never widen access. A failed lookup answers false rather than failing the probe — an
  // unavailable flag should hide a tab, not lock the whole app.
  const isAdmin = await deps.db
    .withSystemScope((session) => isAdminIn(session, userId))
    .catch(() => false);
  // The literal private-sections flag (0097), without isAdminIn's "nobody flagged means everyone"
  // rule. The frontend uses it to decide whether this member may see the private Urge/Quotes
  // sections on a desktop (a phone always shows them). A failed lookup answers false: a member who
  // cannot be proven flagged gets the private sections hidden, not shown.
  const flagged = await deps.db
    .withSystemScope((session) => hasPrivateSectionsIn(session, userId))
    .catch(() => false);
  sendJson(res, 200, { userId, backupConfigured: deps.backupConfigured, isAdmin, flagged });
}

// workspace_timezone isn't a secret (principles.md §12) and every workspace member already
// receives it indirectly on every chat turn via formatCurrentDateContext's system message — this
// just gives the frontend itself (CalendarView/TodayAgenda, computing "today" client-side) the
// same value directly, gated the same way as /v1/chats rather than requiring the admin key.
export async function handleWorkspaceTimezoneGet(
  req: IncomingMessage,
  res: ServerResponse,
  deps: CoreRouteDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }
  sendJson(res, 200, { timezone: await getWorkspaceTimezone(deps.settings) });
}

export async function handleAttachmentExtract(
  req: IncomingMessage,
  res: ServerResponse,
  deps: CoreRouteDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }
  const { status, body } = await extractAttachmentUpload(req);
  sendJson(res, status, body);
}

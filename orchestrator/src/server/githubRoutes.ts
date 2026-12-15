/**
 * @file orchestrator/src/server/githubRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role IO Wrapper — the caller's own GitHub token and write switch
 * @description
 * GET/POST/DELETE /v1/github/credential and PUT /v1/github/write. User-scoped, not admin-gated:
 * a personal access token grants access to one person's repositories rather than the workspace's,
 * so the resolved user_id — never a body field — selects the row (principles.md §4).
 *
 * POST validates the token against GitHub before storing it and records the resulting login as a
 * non-secret label (§12); the token itself is write-only thereafter and is never read back. A
 * token GitHub rejects is a 400 with GitHub's own reason, so a typo fails here rather than
 * silently on the first tool call later.
 *
 * Disconnecting forces the write switch off — a connection that no longer exists must not leave
 * writes enabled. Both the token and the switch are live-read by the github tools on every call,
 * so neither needs a restart.
 *
 * @api-declaration
 * handleGithubCredentialGet(req, res, deps) — GET /v1/github/credential
 * handleGithubCredentialSet(req, res, deps) — POST /v1/github/credential
 * handleGithubCredentialDelete(req, res, deps) — DELETE /v1/github/credential
 * handleGithubWriteSet(req, res, deps) — PUT /v1/github/write
 *
 * @contract
 *   assertions:
 *     purity:          impure (per-user credential store, GitHub validation call)
 *     state_ownership: []
 *     external_io:     [Postgres (RLS-scoped per-user credential store), GitHub API]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AccessIdentityResolver } from '../io/accessIdentity.js';
import { createGithubClient } from '../io/github.js';
import { log } from '../io/logger.js';
import type { UserCredentialStore } from '../io/userCredentials.js';
import type { UserGithubSettingsStore } from '../io/userGithubSettings.js';
import type { ApiKeyStore } from './apiKeyStore.js';
import { authenticate, readJsonBody, sendBodyReadError, sendJson } from './httpUtils.js';

export interface GithubRouteDeps {
  apiKeys: ApiKeyStore;
  accessIdentity: AccessIdentityResolver;
  /** Per-user secrets (GitHub PAT), RLS-scoped — never deployment-wide like `credentials`. */
  userCredentials: UserCredentialStore;
  /** Per-user GitHub write preference, same RLS scope as the token — default false. */
  userGithubSettings: UserGithubSettingsStore;
}

export async function handleGithubCredentialGet(
  req: IncomingMessage,
  res: ServerResponse,
  deps: GithubRouteDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }
  const entry = (await deps.userCredentials.list(userId)).find((c) => c.name === 'github_token');
  const settings = await deps.userGithubSettings.get(userId);
  sendJson(res, 200, {
    configured: entry?.configured ?? false,
    label: entry?.label ?? null,
    updatedAt: entry?.updatedAt ?? null,
    writeEnabled: settings.writeEnabled,
  });
}

export async function handleGithubCredentialSet(
  req: IncomingMessage,
  res: ServerResponse,
  deps: GithubRouteDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }

  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const token =
    typeof raw === 'object' && raw !== null && typeof (raw as { token?: unknown }).token === 'string'
      ? (raw as { token: string }).token.trim()
      : '';
  if (!token) {
    sendJson(res, 400, { error: 'expected { token: non-empty string }' });
    return;
  }

  // Validate before storing: a typo'd or expired token should fail here with GitHub's own reason,
  // not silently on the first tool call later. The login it returns is safe to display back (it is
  // not a secret, §12) and proves which account is connected.
  let login: string;
  try {
    login = (await createGithubClient({ token }).getAuthenticatedUser()).login;
  } catch (err) {
    log.warn(`GitHub token validation failed for user ${userId}`, err);
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'GitHub rejected this token' });
    return;
  }

  const settings = await deps.userGithubSettings.get(userId);
  await deps.userCredentials.set(userId, 'github_token', token, login);
  log.info(`github: saved a token for user ${userId} (${login})`);
  sendJson(res, 200, {
    configured: true,
    label: login,
    updatedAt: new Date().toISOString(),
    writeEnabled: settings.writeEnabled,
  });
}

export async function handleGithubCredentialDelete(
  req: IncomingMessage,
  res: ServerResponse,
  deps: GithubRouteDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }
  await deps.userGithubSettings.setWriteEnabled(userId, false);
  await deps.userCredentials.delete(userId, 'github_token');
  log.info(`github: disconnected the token for user ${userId} and disabled writes`);
  sendJson(res, 200, { configured: false, label: null, updatedAt: null, writeEnabled: false });
}

export async function handleGithubWriteSet(
  req: IncomingMessage,
  res: ServerResponse,
  deps: GithubRouteDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }

  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const enabled =
    typeof raw === 'object' && raw !== null && typeof (raw as { enabled?: unknown }).enabled === 'boolean'
      ? (raw as { enabled: boolean }).enabled
      : undefined;
  if (enabled === undefined) {
    sendJson(res, 400, { error: 'expected { enabled: boolean }' });
    return;
  }

  const settings = await deps.userGithubSettings.setWriteEnabled(userId, enabled);
  log.info(`github: writes ${enabled ? 'enabled' : 'disabled'} for user ${userId}`);
  sendJson(res, 200, { writeEnabled: settings.writeEnabled });
}

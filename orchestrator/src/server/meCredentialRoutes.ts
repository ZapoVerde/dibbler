/**
 * @stamp 2026-11-12
 * @file orchestrator/src/server/meCredentialRoutes.ts
 * @architectural-role IO Wrapper — a member stores their own per-member secret
 * @description
 * `PUT /v1/me/credentials/:name`. The one generic door for a member secret that only needs pasting a
 * token (docs/extensions.md §9). Without it every package that wants a token has to ship a whole
 * Extensions panel just to collect one, which is the friction that made ST's secrets awkward.
 *
 * Four gates, and each one exists because of a specific way this could be wrong:
 *
 *   1. **The caller is authenticated.** The write is always for `authenticate`'s user id, never a body
 *      field, so none of this can be aimed at another member (principles.md §4).
 *   2. **An enabled package declares the name**, as a `member` `secret` with `write: 'form'`. A name
 *      that no installed package declares is a value nothing would read; a name with `write:
 *      'custom'` has a flow that validates it (Notion, GitHub) which this door must not bypass.
 *   3. **The package is running.** A disabled package's routes do not answer, and its token door goes
 *      with them — otherwise turning Notion off would leave a form that writes a token nothing reads.
 *      `isRunning` is the loader's own rule, shared so the two cannot disagree.
 *   4. **The value is a non-empty string.** A blank paste is a mistake, not a deletion; deleting has
 *      its own path through the package's flow.
 *
 * This deliberately does not validate the token against the provider. That is what `write: 'custom'`
 * is for, and pretending otherwise here would give a package a false sense that its secret works.
 *
 * @api-declaration
 * handleMyCredentialSet(req, res, deps) — PUT /v1/me/credentials/:name { value }
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres write, request body)
 *     state_ownership: []
 *     external_io:     [inbound HTTP, Postgres]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { HttpServerDeps } from './http/deps.js';
import { isRunning } from '../orchestrator/pluginRunning.js';
import { authenticate, decodePathSegment, readJsonBody, sendBodyReadError, sendJson } from './httpUtils.js';

/** The declared member secret this path names, when it is one a running package offers as a form. */
function declaredFormSecret(
  deps: HttpServerDeps,
  enabled: ReadonlyMap<string, boolean>,
  name: string,
): { pluginId: string; label: string | null } | undefined {
  for (const plugin of deps.plugins) {
    if (!isRunning(plugin, enabled)) continue;
    const entry = (plugin.info.config ?? []).find(
      (candidate) =>
        candidate.key === name &&
        candidate.kind === 'secret' &&
        candidate.scope === 'member' &&
        (candidate.write ?? 'form') === 'form',
    );
    if (entry) return { pluginId: plugin.info.id, label: entry.label ?? null };
  }
  return undefined;
}

export async function handleMyCredentialSet(
  req: IncomingMessage,
  res: ServerResponse,
  deps: HttpServerDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }

  const path = (req.url ?? '').split('?')[0];
  const prefix = '/v1/me/credentials/';
  const name = path.startsWith(prefix) ? decodePathSegment(path.slice(prefix.length)) : undefined;
  if (!name) {
    sendJson(res, 400, { error: 'expected /v1/me/credentials/<name>' });
    return;
  }

  const stateRows = await deps.pluginState.enabledRows();
  const enabled = new Map(stateRows.map((row) => [row.pluginId, row.enabled]));

  const declared = declaredFormSecret(deps, enabled, name);
  if (!declared) {
    // One message for three situations on purpose: from the caller's side they are the same problem
    // (this name is not something I can set through this door), and naming the package's own flow
    // would be wrong when the package is simply off.
    sendJson(res, 404, {
      error:
        `no running package offers "${name}" as a member credential you can set here. ` +
        'It may not be declared, it may belong to a package that is turned off, or it may have its ' +
        'own connection flow in the Extensions tab.',
    });
    return;
  }

  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const value =
    typeof raw === 'object' && raw !== null && typeof (raw as { value?: unknown }).value === 'string'
      ? (raw as { value: string }).value.trim()
      : '';
  if (!value) {
    sendJson(res, 400, { error: 'expected { value: non-empty string }' });
    return;
  }

  await deps.userCredentials.set(userId, name, value, declared.label ?? undefined);
  sendJson(res, 200, { configured: true, name, pluginId: declared.pluginId });
}

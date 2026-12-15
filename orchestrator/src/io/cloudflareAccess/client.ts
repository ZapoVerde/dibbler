/**
 * @file orchestrator/src/io/cloudflareAccess/client.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — Cloudflare Access policy read/write over the REST API
 * @description
 * The network half of what used to be io/cloudflareAccess.ts, moved verbatim. Cloudflare is the
 * real authentication gate — it verifies the Google login before a request ever reaches this
 * container — and this is the only code that writes its Access policy. The decisions about *what*
 * to write live in model.ts; this file only carries them to the edge and reads the edge back.
 *
 * --- The dangerous part ---
 * Dibbler sits behind the same Access application, so a bad PUT can deny every member, including
 * the admin trying to fix it; only the static admin key / loopback door survives. The caller is
 * expected to hold that door, and the plan is computed and shown before writeEmails is called.
 *
 * --- Two write targets, one read target ---
 * Cloudflare recommends reusable policies, which are account-level objects an application
 * references. The app-scoped URL (`/access/apps/{app}/policies/{policy}`) still READS both kinds,
 * but only a legacy app-scoped policy may be written there: a reusable policy must be updated at
 * `/access/policies/{policy}`. Writing a reusable policy through the app-scoped URL fails, so the
 * target is chosen per snapshot (`reusableFor`) rather than assumed — and an ambiguous answer
 * throws rather than guessing a target and writing to the wrong one.
 *
 * --- What must not escape ---
 * No token ever appears in an error or a log line. Cloudflare's own messages never echo it, and
 * only the status and its error messages are ever surfaced — never the request headers (§12).
 *
 * @api-declaration
 * createCloudflareAccessClient({accountId, appId, policyId, token}) -> CloudflareAccessClient
 *   .readPolicy() -> Promise<AccessPolicySnapshot>
 *   .writeEmails(emails, snapshot) -> Promise<AccessPolicySnapshot> — PUT, then re-read
 *
 * @contract
 *   assertions:
 *     purity:          impure (network IO). Reads and writes the Cloudflare Access API; no token is
 *                      logged or thrown.
 *     state_ownership: []
 *     external_io:     [Cloudflare API]
 */

import { fetchWithRetry } from '../httpRetry.js';
import { log } from '../logger.js';
import { policyWriteBody, toSnapshot } from './model.js';
import type {
  AccessPolicySnapshot,
  CloudflareAccessClient,
  CloudflareAccessConfig,
} from './types.js';

const API_BASE = 'https://api.cloudflare.com/client/v4';

interface CloudflareEnvelope {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  result?: unknown;
}

async function readEnvelope(response: Response, what: string): Promise<unknown> {
  const text = await response.text();
  let body: CloudflareEnvelope | undefined;
  try {
    body = text ? (JSON.parse(text) as CloudflareEnvelope) : undefined;
  } catch {
    body = undefined;
  }
  if (!response.ok || body?.success === false) {
    // Cloudflare's own messages never echo the token, but only the status and its messages are
    // ever surfaced — never the request headers (§12).
    const detail = body?.errors?.map((error) => error.message ?? `code ${error.code}`).join('; ');
    throw new Error(`Cloudflare ${what} failed (${response.status})${detail ? `: ${detail}` : ''}`);
  }
  return body?.result;
}

export function createCloudflareAccessClient(config: CloudflareAccessConfig): CloudflareAccessClient {
  const appBase = `${API_BASE}/accounts/${encodeURIComponent(config.accountId)}`
    + `/access/apps/${encodeURIComponent(config.appId)}`
    + `/policies/${encodeURIComponent(config.policyId)}`;
  const reusableBase = `${API_BASE}/accounts/${encodeURIComponent(config.accountId)}`
    + `/access/policies/${encodeURIComponent(config.policyId)}`;
  const headers = {
    authorization: `Bearer ${config.token}`,
    'content-type': 'application/json',
  };

  // Undefined until answered: 'reusable' is a property of the policy, not of a request, so it is
  // resolved once per client and then reused.
  let reusable: boolean | undefined;

  async function readPolicy(): Promise<AccessPolicySnapshot> {
    const response = await fetchWithRetry(appBase, { headers });
    return toSnapshot(config.policyId, await readEnvelope(response, 'policy read'));
  }

  /** Whether the PUT must go to the account-level reusable endpoint. `raw.reusable` answers it
   *  directly when Cloudflare returns it; otherwise one GET decides it — 200 means the policy is
   *  reachable as a reusable policy, 404 means it is app-scoped. Any other failure throws rather
   *  than guessing a target and writing to the wrong one. */
  async function reusableFor(snapshot: AccessPolicySnapshot): Promise<boolean> {
    if (typeof snapshot.raw.reusable === 'boolean') return snapshot.raw.reusable;
    if (reusable !== undefined) return reusable;
    const response = await fetchWithRetry(reusableBase, { headers });
    if (response.status === 404) {
      reusable = false;
      return false;
    }
    await readEnvelope(response, 'reusable-policy check');
    reusable = true;
    return true;
  }

  return {
    readPolicy,

    async writeEmails(emails, snapshot) {
      const target = (await reusableFor(snapshot)) ? reusableBase : appBase;
      const body = policyWriteBody(snapshot.raw, emails);
      log.info(
        `updating Cloudflare Access policy ${config.policyId} to ${emails.length} email rule(s) `
        + `(${target === reusableBase ? 'reusable' : 'app-scoped'})`,
      );
      const response = await fetchWithRetry(target, {
        method: 'PUT',
        headers,
        body: JSON.stringify(body),
      });
      const updated = toSnapshot(config.policyId, await readEnvelope(response, 'policy update'));
      // Re-read rather than trusting the echoed body: Cloudflare may normalise or merge rules, and
      // the caller's next diff must be computed from what the edge actually holds.
      return updated.rules.length > 0 ? updated : readPolicy();
    },
  };
}

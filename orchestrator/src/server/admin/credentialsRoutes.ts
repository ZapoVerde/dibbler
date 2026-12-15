/**
 * @file orchestrator/src/server/admin/credentialsRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role IO Wrapper — provider credentials and the deployment chat default
 * @description
 * GET/POST /v1/admin/credentials (io/providerCredentials.ts) and GET/POST /v1/admin/settings
 * (io/llmConnections/) plus GET /v1/admin/settings/models. These are the two admin surfaces that
 * existed before the connection registry and still back the Settings tab's credential fields and
 * default-connection picker.
 *
 * Never returns a plaintext or ciphertext credential value — listCredentials only ever reports
 * whether each fixed name (CREDENTIAL_NAMES) is configured and when it was last touched.
 * Write-only by construction (principles.md §12): credentials can be set/rotated, never viewed
 * back.
 *
 * A successful credential POST answers 200 and does not restart. The shared LLM provider
 * (io/llm/liveProvider.ts) resolves the active connection — and therefore decrypts the current
 * key — on every call, so the next model call uses the new value. Every breaker is cleared at the
 * same time, because a restart used to be what gave a rotated key one fresh probe. A settings POST
 * works the same way: every reader resolves the active row live, and a model/supportsVision edit
 * on the active row is applied before activation.
 *
 * @api-declaration
 * handleAdminCredentialsList(res, deps) — GET /v1/admin/credentials
 * handleAdminCredentialsSet(req, res, deps) — POST /v1/admin/credentials
 * handleAdminSettingsGet(res, deps) — GET /v1/admin/settings
 * handleAdminSettingsModels(req, res, deps) — GET /v1/admin/settings/models?profile=
 * handleAdminSettingsSet(req, res, deps) — POST /v1/admin/settings
 *
 * @contract
 *   assertions:
 *     purity:          impure (credential store IO, connection store IO, breaker state)
 *     state_ownership: []
 *     external_io:     [Postgres (encrypted credential store and registry)]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { log } from '../../io/logger.js';
import { breakerResetAll } from '../../io/llm/llmBreaker.js';
import {
  listCredentials,
  parseSetCredentialBody,
  setCredential,
} from '../adminServer.js';
import { listModelsForConnection } from '../connections/catalog.js';
import { parseChatDefault } from '../connections/parsing.js';
import { readJsonBody, sendBodyReadError, sendJson } from '../httpUtils.js';
import { LIMITS_READING_CREDENTIALS } from '../../io/providerLimits/read.js';
import { resetProviderLimitsCache } from '../../io/providerLimits/cache.js';
import type { AdminRouteDeps } from './deps.js';

export async function handleAdminCredentialsList(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const credentials = await listCredentials(deps.credentials);
  sendJson(res, 200, { credentials });
}

export async function handleAdminCredentialsSet(
  req: IncomingMessage,
  res: ServerResponse,
  deps: AdminRouteDeps,
): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }

  const parsed = parseSetCredentialBody(raw);
  if (!parsed) {
    sendJson(res, 400, { error: 'expected { name: a credential name, value: non-empty string }' });
    return;
  }

  if (!(await deps.credentials.isWritable(parsed.name))) {
    // A name no installed package declares. Refused here rather than accepted-and-ignored, because a
    // value nothing reads is the failure mode the registry exists to prevent — and the message says
    // which of the two possible mistakes it is.
    sendJson(res, 400, {
      error:
        `no installed package declares the credential "${parsed.name}". ` +
        'Its value would be stored but nothing would read it. Check Settings → Plugins, or the ' +
        'package\'s own info.credentialNames.',
    });
    return;
  }

  await setCredential(deps.credentials, parsed.name, parsed.value);

  // The value is read per call now, so the next LLM call sees it. Clearing the breakers is the
  // other half of what the restart used to do: a key that had been failing gets one fresh probe
  // rather than waiting out a cooldown earned by the old value.
  breakerResetAll();
  log.info(`credential "${parsed.name}" rotated — the next call that resolves it uses the new value`);

  // The Limits page caches every provider's reading for a minute. A key just saved for one of them
  // is exactly the case where that minute would be wrong, so the cache is dropped rather than waited
  // out. Cheap and idempotent: the next caller pays for one upstream read.
  if (LIMITS_READING_CREDENTIALS.has(parsed.name)) resetProviderLimitsCache();

  sendJson(res, 200, { status: 'applied' });
}

export function connectionSummary(
  rows: Awaited<ReturnType<AdminRouteDeps['llmConnections']['list']>>,
  fallbackConnectionId: string | null = null,
  fallbackGroundingConnectionId: string | null = null,
) {
  const active = rows.find((row) => row.isActive);
  return {
    activeProfile: active?.name ?? '',
    activeModel: active?.model ?? '',
    /** Which named connection chat falls back to on a capacity/quota failure. Null = no fallback. */
    fallbackConnectionId,
    /** Which Grounding row research falls back to when the active one fails. Null = no fallback. */
    fallbackGroundingConnectionId,
    profileNames: rows.map((row) => row.name),
    visionCapableProfiles: rows.filter((row) => row.supportsVision).map((row) => row.name),
    connections: rows,
  };
}

export async function handleAdminSettingsGet(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const [fallback, fallbackGrounding] = await Promise.all([
    deps.settings.get('fallback_llm_connection_id'),
    deps.settings.get('fallback_grounding_connection_id'),
  ]);
  sendJson(res, 200, connectionSummary(await deps.llmConnections.list(), fallback || null, fallbackGrounding || null));
}

export async function handleAdminSettingsModels(
  req: IncomingMessage,
  res: ServerResponse,
  deps: AdminRouteDeps,
): Promise<void> {
  const profileName = new URL(req.url ?? '', 'http://placeholder').searchParams.get('profile');
  if (!profileName) {
    sendJson(res, 400, { error: 'expected a ?profile=<name> query parameter' });
    return;
  }

  const connection = await deps.llmConnections.resolveByName(profileName)
    ?? await deps.llmConnections.resolveById(profileName);
  if (!connection) {
    sendJson(res, 404, { error: `unknown connection "${profileName}"` });
    return;
  }
  try {
    const result = await listModelsForConnection(deps.llmConnections, connection.connectionId);
    sendJson(res, 200, result);
  } catch (err) {
    log.error(`failed to list models for connection "${profileName}"`, err);
    sendJson(res, 502, { error: 'failed to reach this connection to list its models' });
  }
}

export async function handleAdminSettingsSet(
  req: IncomingMessage,
  res: ServerResponse,
  deps: AdminRouteDeps,
): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }

  const parsed = parseChatDefault(raw);
  if (!parsed) {
    sendJson(res, 400, {
      error: 'expected { connectionId?, model?, supportsVision?, fallbackConnectionId?, fallbackGroundingConnectionId? } with at least one selector',
    });
    return;
  }

  if (parsed.fallbackConnectionId !== undefined) {
    if (parsed.fallbackConnectionId === null || parsed.fallbackConnectionId === '') {
      await deps.settings.set('fallback_llm_connection_id', '');
    } else {
      const fallback = await deps.llmConnections.resolveById(parsed.fallbackConnectionId);
      if (!fallback) {
        sendJson(res, 404, { error: `unknown fallback connection "${parsed.fallbackConnectionId}"` });
        return;
      }
      await deps.settings.set('fallback_llm_connection_id', fallback.connectionId);
    }
  }

  if (parsed.fallbackGroundingConnectionId !== undefined) {
    if (parsed.fallbackGroundingConnectionId === null || parsed.fallbackGroundingConnectionId === '') {
      await deps.settings.set('fallback_grounding_connection_id', '');
    } else {
      const fallback = await deps.groundingConnections.resolveById(parsed.fallbackGroundingConnectionId);
      if (!fallback) {
        sendJson(res, 404, { error: `unknown fallback grounding connection "${parsed.fallbackGroundingConnectionId}"` });
        return;
      }
      await deps.settings.set('fallback_grounding_connection_id', fallback.id);
    }
  }

  if (parsed.connectionId) {
    const current = await deps.llmConnections.resolveById(parsed.connectionId)
      ?? await deps.llmConnections.resolveByName(parsed.connectionId);
    if (!current) {
      sendJson(res, 404, { error: `unknown connection "${parsed.connectionId}"` });
      return;
    }
    if (parsed.model !== undefined || parsed.supportsVision !== undefined) {
      await deps.llmConnections.update(current.connectionId, {
        ...(parsed.model !== undefined ? { model: parsed.model } : {}),
        ...(parsed.supportsVision !== undefined ? { supportsVision: parsed.supportsVision } : {}),
      });
    }
    if (!await deps.llmConnections.activate(current.connectionId)) {
      sendJson(res, 404, { error: 'connection not found' });
      return;
    }
  }

  // No restart: every reader resolves the active row live.
  sendJson(res, 200, { status: 'saved' });
}

/**
 * @file bridge/whatsapp/src/config.js
 * @stamp 2026-11-08
 * @architectural-role Pure Function — environment parsing for the bridge
 * @description
 * The bridge is one service for the whole household, holding one WhatsApp session per member. It
 * is not a per-user sidecar and takes no per-user configuration: members are created and removed
 * through the control API the app calls, and each gets a directory under `WA_AUTH_ROOT` keyed by
 * their Dibbler user_id.
 *
 * The shared token authenticates both directions: the app calls the bridge's control API with it,
 * and the bridge calls the orchestrator's internal ingest route with it. When it is unset the
 * bridge idles with a clear log line instead of crash-looping; index.js starts no control server
 * in that state, so there is no unauthenticated door. Onboarding reports "not configured".
 *
 * @api-declaration
 * loadConfig(env) — validated config object
 */

function positiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function loadConfig(env = process.env) {
  const baseUrl = (env.DIBBLER_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const token = (env.DIBBLER_WHATSAPP_BRIDGE_TOKEN ?? '').trim();

  if (!baseUrl) throw new Error('DIBBLER_BASE_URL is required (e.g. http://orchestrator:8787)');
  if (!/^https?:\/\//.test(baseUrl)) throw new Error('DIBBLER_BASE_URL must start with http:// or https://');

  return {
    baseUrl,
    // Optional so a deployment that has not configured WhatsApp yet idles with a clear log line
    // instead of crash-looping. index.js starts nothing when this is null.
    token: token || null,
    authRoot: env.WA_AUTH_ROOT?.trim() || '/data',
    port: positiveInt(env.WA_PORT, 8791),
    batchMs: positiveInt(env.WA_BATCH_MS, 2000),
    batchMax: positiveInt(env.WA_BATCH_MAX, 100),
    queueMax: positiveInt(env.WA_QUEUE_MAX, 5000),
    // Off by default: a first link replays up to a year of history, and archiving that burst is a
    // deliberate choice rather than something onboarding should do by accident.
    backfill: env.WA_BACKFILL === 'true',
    logLevel: env.WA_LOG_LEVEL?.trim() || 'info',
  };
}

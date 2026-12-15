/**
 * @file bridge/whatsapp/src/index.js
 * @stamp 2026-11-08
 * @architectural-role Orchestrator — one service, one session per member
 * @description
 * The bridge is deployed once with the root stack. It restores every saved session on boot, then
 * waits for the app to create or remove sessions through the control API. There is no per-member
 * container, environment file or terminal command: onboarding is the Settings panel calling
 * `POST /sessions/:userId/link`, and disconnect is its DELETE.
 *
 * `WA_BRIDGE_TOKEN` protects both directions — the app's control calls and this process's ingest
 * calls — and is mandatory (config.js fails closed).
 *
 * Session state lives under `WA_AUTH_ROOT/<user_id>` on a named volume. It is a credential, not
 * cache: losing it means re-pairing, leaking it means someone else can act as a linked device.
 *
 * @api-declaration
 * main — module side effect when run directly
 */

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import pino from 'pino';
import { loadConfig } from './config.js';
import { createIngestClient } from './ingestClient.js';
import { createSession } from './session.js';
import { startControlServer } from './controlServer.js';

const cfg = loadConfig();
const logger = pino({ level: cfg.logLevel });
const ingest = createIngestClient({ baseUrl: cfg.baseUrl, token: cfg.token, logger });

const sessions = new Map();

function sessionFor(userId) {
  let session = sessions.get(userId);
  if (!session) {
    session = createSession({
      userId,
      authRoot: cfg.authRoot,
      logger,
      ingest,
      backfill: cfg.backfill,
      batchMs: cfg.batchMs,
      batchMax: cfg.batchMax,
      queueMax: cfg.queueMax,
    });
    sessions.set(userId, session);
  }
  return session;
}

const manager = {
  count() {
    return sessions.size;
  },

  status(userId) {
    const session = sessions.get(userId);
    return session
      ? session.status()
      : { state: 'disconnected', linkedJid: null, lastSeen: null, pairingCode: null, expiresAt: null };
  },

  async link(userId, phoneNumber) {
    return sessionFor(userId).link(phoneNumber);
  },

  async disconnect(userId) {
    const session = sessions.get(userId);
    if (!session) return;
    await session.disconnect();
    sessions.delete(userId);
  },
};

async function restoreSessions() {
  let entries;
  try {
    entries = await readdir(cfg.authRoot, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entry.name)) continue;

    const session = sessionFor(entry.name);
    if (!session.hasSession()) continue;
    try {
      await session.restore();
      logger.info(`restored session ${entry.name}`);
    } catch (err) {
      logger.error(`could not restore session ${entry.name}: ${err.message}`);
    }
  }
}

async function shutdown(signal) {
  logger.info(`${signal} received; closing ${sessions.size} session(s)`);
  await Promise.allSettled([...sessions.values()].map((s) => s.stop()));
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error('unhandled rejection', err));

if (!cfg.token) {
  logger.error(
    'DIBBLER_WHATSAPP_BRIDGE_TOKEN is not set — WhatsApp is disabled. Set the token in the stack secrets and redeploy.',
  );
  // Stay alive rather than crash-looping; the orchestrator reports the feature as unavailable.
  setInterval(() => {}, 1 << 30);
} else {
  startControlServer({ port: cfg.port, token: cfg.token, manager, logger });
  void restoreSessions().catch((err) => logger.error(`session restore failed: ${err.message}`));
}

/**
 * @file bridge/whatsapp/src/session.js
 * @stamp 2026-11-08
 * @architectural-role Stateful Owner — one member's WhatsApp linked-device session
 * @description
 * Owns a single Baileys socket, its auth directory, its queue and its status. The bridge's index
 * owns the map of these; nothing outside this file touches a socket.
 *
 * Onboarding is driven by the app, not a terminal: `link(phone)` creates the socket, calls
 * `requestPairingCode(phone)` and returns the eight-character code, which the Settings panel shows
 * with the exact phone-side path. There is no QR path and no per-user CLI step. A session created
 * without `link` is a restore after restart: it opens from the saved auth state and reconnects on
 * its own.
 *
 * Safety invariants (same as the earlier single-account bridge):
 *  - read-only: `readMessages` is never called, so no blue ticks;
 *  - no generic send: there is no `send(jid, text)` in this file at all;
 *  - `markOnlineOnConnect: false` plus periodic `presence: unavailable` so the member's phone keeps
 *    receiving its own notifications;
 *  - `syncFullHistory: false` and a freshness window, so the first-link replay is not archived
 *    unless `WA_BACKFILL` is deliberately turned on;
 *  - OTP-shaped codes are redacted before ingest.
 *
 * A logged-out session deletes its auth directory and reports `logged_out`; re-linking creates a
 * fresh one. A transient close reconnects with a short delay and keeps the directory.
 *
 * @api-declaration
 * createSession({ userId, authRoot, logger, ingest, backfill, batchMs, batchMax, queueMax })
 *   .link(phoneNumber) -> { code, expiresAt }
 *   .status() -> { state, linkedJid, lastSeen, pairingCode, expiresAt }
 *   .disconnect() -> void
 *   .stop() -> void
 *
 * @contract
 *   assertions:
 *     purity:          impure (filesystem, network, WebSocket via Baileys)
 *     state_ownership: [the socket, auth directory, queue, timers, status fields]
 *     external_io:     [WhatsApp Web protocol, the orchestrator ingest route, filesystem]
 */

import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import { describeChat, normalizeMessage } from './normalize.js';
import { redactCredentials } from './redact.js';

const STALE_AFTER_MS = 5 * 60 * 1000;
const LINK_TIMEOUT_MS = 5 * 60 * 1000;
const RECONNECT_MS = 5000;
const SKIP_CHAT = /(@broadcast|@newsletter)$/;
const USER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalisePhone(raw) {
  const digits = String(raw ?? '').replace(/[^\d]/g, '');
  if (digits.length < 7 || digits.length > 15) {
    throw new Error('phone number must be 7–15 digits including the country code');
  }
  return digits;
}

export function createSession({
  userId,
  authRoot,
  logger,
  ingest,
  backfill = false,
  batchMs = 2000,
  batchMax = 100,
  queueMax = 5000,
}) {
  if (!USER_ID_RE.test(userId)) throw new Error('session user id is not a uuid');

  const authDir = join(authRoot, userId);
  const queue = [];
  const groupTitles = new Map();

  const state = {
    sock: null,
    status: 'disconnected',
    linkedJid: null,
    lastSeen: null,
    pairingCode: null,
    linkExpiresAt: null,
    selfJid: null,
    ownJids: new Set(),
    startedAt: 0,
    starting: false,
    stopped: false,
    registered: false,
    resuming: false,
    pendingPhone: null,
    pairingRequested: false,
    linkWaiter: null,
    flushTimer: null,
    linkTimer: null,
    reconnectTimer: null,
    presenceTimer: null,
    flushing: false,
  };

  function clearTimer(name) {
    if (state[name]) {
      clearTimeout(state[name]);
      clearInterval(state[name]);
      state[name] = null;
    }
  }

  function scheduleReconnect(delay = RECONNECT_MS) {
    if (state.stopped || state.reconnectTimer) return;
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      void start().catch((err) => logger.error(`reconnect failed for ${userId}: ${err.message}`));
    }, delay);
  }

  function scheduleLinkTimeout() {
    clearTimer('linkTimer');
    state.linkTimer = setTimeout(() => {
      state.linkTimer = null;
      if (state.status !== 'linking') return;
      state.pairingCode = null;
      state.linkExpiresAt = null;
      void stop();
      logger.info(`link timed out for ${userId}`);
    }, LINK_TIMEOUT_MS);
  }

  async function flush() {
    if (state.flushing || queue.length === 0) return;
    state.flushing = true;
    clearTimer('flushTimer');

    const batch = queue.splice(0, batchMax);
    try {
      await ingest.send(userId, batch);
      logger.info(`archived ${batch.length} message(s) for ${userId}`);
    } catch (err) {
      if (typeof err.status === 'number' && err.status >= 400 && err.status < 500) {
        logger.error(`ingest rejected ${batch.length} message(s) for ${userId} (${err.status}); dropping: ${err.message}`);
      } else {
        logger.error(`ingest failed for ${userId}; requeueing ${batch.length}: ${err.message}`);
        queue.unshift(...batch);
      }
    } finally {
      state.flushing = false;
      if (queue.length > 0 && !state.flushTimer) {
        state.flushTimer = setTimeout(() => void flush(), RECONNECT_MS);
      }
    }
  }

  function enqueue(message) {
    queue.push(message);
    if (queue.length > queueMax) {
      const dropped = queue.splice(0, queue.length - queueMax);
      logger.warn(`queue over ${queueMax} for ${userId}; dropped ${dropped.length} oldest`);
    }
    if (queue.length >= batchMax) void flush();
    else if (!state.flushTimer) state.flushTimer = setTimeout(() => void flush(), batchMs);
  }

  async function chatFor(message) {
    const chat = describeChat(message, state.ownJids);
    if (chat.kind === 'group') {
      if (!groupTitles.has(chat.waChatId)) {
        try {
          const meta = await state.sock.groupMetadata(chat.waChatId);
          groupTitles.set(chat.waChatId, meta.subject ?? null);
        } catch {
          groupTitles.set(chat.waChatId, null);
        }
      }
      chat.title = groupTitles.get(chat.waChatId) ?? null;
    } else if (chat.kind === 'dm' && !message.key.fromMe) {
      chat.title = message.pushName ?? null;
    }
    return chat;
  }

  async function onMessagesUpsert({ messages, type }) {
    if (type !== 'notify' || !state.sock || !state.selfJid) return;

    for (const message of messages) {
      if (!message?.message || !message.key?.remoteJid) continue;
      if (message.key.remoteJid === 'status@broadcast' || SKIP_CHAT.test(message.key.remoteJid)) continue;

      const sentAt = Number(message.messageTimestamp) * 1000;
      if (!backfill && sentAt < state.startedAt - STALE_AFTER_MS) continue;

      const chat = await chatFor(message);
      const normalized = normalizeMessage(message, { chat, isBot: false });
      if (!normalized) continue;

      normalized.body = redactCredentials(normalized.body);
      normalized.caption = redactCredentials(normalized.caption);
      enqueue(normalized);
    }
  }

  function settleLink(error, result) {
    const waiter = state.linkWaiter;
    if (!waiter) return;
    state.linkWaiter = null;
    clearTimeout(waiter.timer);
    if (error) waiter.reject(error);
    else waiter.resolve(result);
  }

  function waitForPairingCode(timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        state.linkWaiter = null;
        reject(new Error('WhatsApp did not issue a pairing code in time — try again'));
      }, timeoutMs);
      state.linkWaiter = { resolve, reject, timer };
    });
  }

  async function start() {
    if (state.starting) return;
    state.starting = true;
    state.stopped = false;
    clearTimer('reconnectTimer');

    try {
      await mkdir(authDir, { recursive: true });
      const { state: authState, saveCreds } = await useMultiFileAuthState(authDir);
      state.registered = authState.creds.registered;

      let version;
      try {
        ({ version } = await fetchLatestBaileysVersion());
      } catch (err) {
        logger.warn(`could not fetch the latest WhatsApp Web version: ${err.message}`);
      }

      const sock = makeWASocket({
        version,
        auth: authState,
        logger,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        printQRInTerminal: false,
      });

      state.sock = sock;
      state.startedAt = Date.now();
      state.status =
        state.resuming || (state.pendingPhone && !state.registered) ? 'linking' : 'disconnected';

      sock.ev.on('creds.update', saveCreds);
      sock.ev.on('messages.upsert', (event) =>
        void onMessagesUpsert(event).catch((err) => logger.error(`upsert handler failed for ${userId}`, err)),
      );

      sock.ev.on('connection.update', async (update) => {
        const { connection, qr, lastDisconnect } = update;

        // The socket is only ready to take a pairing-code request once WhatsApp has offered a
        // pairing session. Asking earlier is what produced "Connection Closed" (and then a 401
        // that looked like a logout), so the QR event is the readiness signal even though the UI
        // never shows a QR.
        if (qr && state.pendingPhone && !state.registered && !state.pairingRequested) {
          state.pairingRequested = true;
          try {
            const code = await sock.requestPairingCode(state.pendingPhone);
            state.pairingCode = code;
            state.linkExpiresAt = new Date(Date.now() + LINK_TIMEOUT_MS).toISOString();
            state.status = 'linking';
            scheduleLinkTimeout();
            settleLink(null, { code, expiresAt: state.linkExpiresAt });
            logger.info(`pairing code issued for ${userId}`);
          } catch (err) {
            state.pendingPhone = null;
            state.pairingRequested = false;
            state.status = 'disconnected';
            settleLink(err instanceof Error ? err : new Error(String(err)));
            await sock.end(undefined).catch(() => {});
          }
          return;
        }

        if (connection === 'open' && sock.user?.id) {
          state.selfJid = jidNormalizedUser(sock.user.id);
          state.ownJids = new Set([state.selfJid]);
          if (sock.user.lid) state.ownJids.add(jidNormalizedUser(sock.user.lid));
          state.status = 'connected';
          state.registered = true;
          state.resuming = false;
          state.pendingPhone = null;
          state.pairingRequested = false;
          state.linkedJid = state.selfJid;
          state.lastSeen = new Date().toISOString();
          state.pairingCode = null;
          state.linkExpiresAt = null;
          clearTimer('linkTimer');
          logger.info(`whatsapp connected for ${userId} as ${state.selfJid}`);

          await sock.sendPresenceUpdate('unavailable').catch(() => {});
          if (!state.presenceTimer) {
            state.presenceTimer = setInterval(() => {
              void state.sock?.sendPresenceUpdate('unavailable').catch(() => {});
            }, 5 * 60 * 1000);
            state.presenceTimer.unref();
          }
          return;
        }

        if (connection !== 'close') return;

        clearTimer('presenceTimer');
        state.lastSeen = new Date().toISOString();

        if (state.stopped) return;

        const code = lastDisconnect?.error?.output?.statusCode;

        // 515 is not a failure: WhatsApp accepted the pairing and requires a fresh connection to
        // finish logging in. Reconnect promptly and keep the UI in the linking state; before this
        // branch existed, the phone sat on "logging in" forever.
        if (code === DisconnectReason.restartRequired) {
          if (state.linkWaiter) {
            settleLink(new Error('WhatsApp restarted the pairing connection — try again'));
          }
          state.resuming = true;
          state.pendingPhone = null;
          state.pairingRequested = false;
          state.pairingCode = null;
          state.linkExpiresAt = null;
          clearTimer('linkTimer');
          state.status = 'linking';
          state.sock = null;
          logger.info(`whatsapp pairing accepted for ${userId}; reconnecting to finish login`);
          scheduleReconnect(500);
          return;
        }

        if (state.linkWaiter) {
          settleLink(
            new Error(
              code === DisconnectReason.loggedOut
                ? 'WhatsApp rejected the link — try again'
                : 'connection closed before a pairing code was issued',
            ),
          );
        }
        state.pendingPhone = null;
        state.pairingRequested = false;
        state.resuming = false;
        state.pairingCode = null;
        state.linkExpiresAt = null;

        if (code === DisconnectReason.loggedOut) {
          state.status = 'logged_out';
          state.registered = false;
          state.selfJid = null;
          state.ownJids = new Set();
          state.linkedJid = null;
          state.sock = null;
          await rm(authDir, { recursive: true, force: true }).catch(() => {});
          logger.warn(`whatsapp logged out for ${userId}; auth state removed, re-link required`);
          return;
        }

        state.status = 'disconnected';
        state.sock = null;

        // A never-registered session has nothing to reconnect to: pairing failed, and retrying
        // without a fresh code would just spin. The member asks for a new code when ready.
        if (!state.registered) {
          logger.warn(`pairing connection closed for ${userId} (${code ?? 'unknown'}); waiting for a retry`);
          return;
        }

        logger.warn(`whatsapp connection closed for ${userId} (${code ?? 'unknown'}); reconnecting`);
        scheduleReconnect();
      });
    } finally {
      state.starting = false;
    }
  }

  async function stop() {
    state.stopped = true;
    clearTimer('flushTimer');
    clearTimer('linkTimer');
    clearTimer('reconnectTimer');
    clearTimer('presenceTimer');
    if (state.linkWaiter) settleLink(new Error('link cancelled'));
    state.pendingPhone = null;
    state.pairingRequested = false;
    state.resuming = false;
    state.registered = false;
    state.pairingCode = null;
    state.linkExpiresAt = null;
    state.status = 'disconnected';
    const sock = state.sock;
    state.sock = null;
    if (sock) {
      await sock.end(undefined).catch(() => {});
    }
    await flush().catch(() => {});
  }

  return {
    userId,

    async link(phoneNumber) {
      if (state.status === 'connected') {
        return { alreadyConnected: true, linkedJid: state.linkedJid };
      }
      const phone = normalisePhone(phoneNumber);

      // A stale or partially-open socket cannot take a pairing request; "Connection Closed" was
      // exactly that. Tear it down first and start one clean handshake.
      if (state.sock) await stop();

      state.resuming = false;
      state.pendingPhone = phone;
      state.pairingRequested = false;
      state.pairingCode = null;
      state.linkExpiresAt = null;
      state.status = 'linking';

      const wait = waitForPairingCode(30_000);
      try {
        await start();
      } catch (err) {
        settleLink(err instanceof Error ? err : new Error(String(err)));
      }

      // A saved session can be disconnected without being logged out (a transient close). It has
      // no pairing code to issue: either it comes back on its own, or the member disconnects it
      // first. Saying so beats a 30-second timeout.
      if (state.registered) {
        state.pendingPhone = null;
        state.pairingRequested = false;
        settleLink(new Error('already linked'));
        await wait.catch(() => {});
        if (state.status === 'connected') {
          return { alreadyConnected: true, linkedJid: state.linkedJid };
        }
        throw new Error('this WhatsApp account is already linked and reconnecting — try again in a moment');
      }

      const issued = await wait;
      return {
        alreadyConnected: false,
        code: issued.code,
        expiresAt: issued.expiresAt,
      };
    },

    status() {
      return {
        state: state.status,
        linkedJid: state.linkedJid,
        lastSeen: state.lastSeen,
        pairingCode: state.status === 'linking' ? state.pairingCode : null,
        expiresAt: state.status === 'linking' ? state.linkExpiresAt : null,
      };
    },

    async disconnect() {
      await stop();
      await rm(authDir, { recursive: true, force: true }).catch(() => {});
      state.linkedJid = null;
      state.selfJid = null;
      state.ownJids = new Set();
      state.lastSeen = null;
      logger.info(`whatsapp disconnected and session removed for ${userId}`);
    },

    stop,

    /** Reopen a saved session without issuing a pairing code. Used on boot. */
    async restore() {
      await start();
    },

    hasSession() {
      return existsSync(join(authDir, 'creds.json'));
    },
  };
}

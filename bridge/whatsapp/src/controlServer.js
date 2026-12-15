/**
 * @file bridge/whatsapp/src/controlServer.js
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — the app-facing session control API
 * @description
 * The orchestrator is the only caller. Paths are keyed by the Dibbler user_id the orchestrator
 * resolved from the member's own request; the bridge never accepts a "whose session" value from a
 * body, only the path segment the app chose. The shared token is checked in constant time on every
 * call except the compose health check.
 *
 * There is deliberately no route that lists sessions. A member's connection state is theirs; the
 * app's own status route is user-scoped, and nothing here offers an admin a cross-member view.
 *
 * @api-declaration
 * startControlServer({ port, token, manager, logger }) — http.Server
 */

import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

const MAX_BODY_BYTES = 8 * 1024;
const SESSION_RE = /^\/sessions\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const LINK_RE = /^\/sessions\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/link$/i;

function authorised(header, token) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice('Bearer '.length));
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error('request body too large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

export function startControlServer({ port, token, manager, logger }) {
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/healthz') {
      return reply(res, 200, { ok: true, sessions: manager.count() });
    }

    if (!authorised(req.headers.authorization, token)) {
      return reply(res, 401, { error: 'missing or incorrect bridge token' });
    }

    try {
      const link = LINK_RE.exec(req.url ?? '');
      if (link) {
        if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' });
        const body = await readJson(req);
        if (typeof body.phone_number !== 'string' || body.phone_number.trim() === '') {
          return reply(res, 400, { error: 'phone_number is required' });
        }
        const result = await manager.link(link[1], body.phone_number);
        if (result.alreadyConnected) {
          return reply(res, 409, { error: 'this account is already connected', linkedJid: result.linkedJid });
        }
        return reply(res, 200, { mode: 'code', code: result.code, expiresAt: result.expiresAt });
      }

      const session = SESSION_RE.exec(req.url ?? '');
      if (session) {
        if (req.method === 'GET') {
          return reply(res, 200, manager.status(session[1]));
        }
        if (req.method === 'DELETE') {
          await manager.disconnect(session[1]);
          return reply(res, 200, { state: 'disconnected' });
        }
        return reply(res, 405, { error: 'method not allowed' });
      }

      return reply(res, 404, { error: 'not found' });
    } catch (err) {
      logger.error(`control request failed: ${err.message}`);
      return reply(res, 500, { error: err.message });
    }
  });

  server.listen(port, '0.0.0.0', () => logger.info(`whatsapp control API listening on :${port}`));
  return server;
}

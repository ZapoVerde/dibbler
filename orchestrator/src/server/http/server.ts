/**
 * @file orchestrator/src/server/http/server.ts
 * @stamp 2026-11-06
 * @architectural-role IO Wrapper — the HTTP listener and its request boundary
 * @description
 * Binds the port, hands each request to the ordered registry, and turns anything unhandled into a
 * 500. This is the only module in the server package that owns a listening socket.
 *
 * The catch here is the last resort, not a routing concern: a handler that throws past its own
 * catches gets a bare `{ error: 'internal error' }` if headers have not gone out yet, and a log
 * line either way. A handler that has already started an SSE response is expected to terminate it
 * itself (chatCompletionStream.ts's error path ends with [DONE]) — by the time it reaches here the
 * only safe action is to stop writing.
 *
 * One exception to the bare 500: a body that could not be read is not an internal failure, so it
 * keeps its own status here too — 413 over httpUtils.ts's cap, 400 for malformed JSON. That is what
 * makes the routes which read a body without catching (posting a chat, vision config, a package's
 * own route) honest about bad client input without each having to repeat the mapping; routes that
 * do catch answer through sendBodyReadError and never reach here.
 *
 * `if (!res.headersSent)` is what makes that safe rather than a double-write crash.
 *
 * @api-declaration
 * startHttpServer(deps) — binds deps.port and returns the http.Server
 * respondUnhandledError(res, err) — the last-resort mapping: 413 over the body cap, 400 for an
 *   unreadable body, 500 for anything else
 *
 * @contract
 *   assertions:
 *     purity:          impure (opens a listening socket)
 *     state_ownership: [the http.Server instance it creates]
 *     external_io:     [inbound HTTP]
 */

import { createServer, type Server, type ServerResponse } from 'node:http';
import { log } from '../../io/logger.js';
import { JsonBodyParseError, JsonBodyTooLargeError, sendJson } from '../httpUtils.js';
import type { HttpServerDeps } from './deps.js';
import { dispatch } from './routes/registry.js';

/** The last-resort answer for an error no handler caught. Exported so the routing verification can
 *  exercise it without binding a port. */
export function respondUnhandledError(res: ServerResponse, err: unknown): void {
  if (err instanceof JsonBodyTooLargeError) {
    sendJson(res, 413, { error: 'request body too large' });
    return;
  }
  if (err instanceof JsonBodyParseError) {
    sendJson(res, 400, { error: 'expected a JSON request body' });
    return;
  }
  sendJson(res, 500, { error: 'internal error' });
}

export function startHttpServer(deps: HttpServerDeps): Server {
  const server = createServer((req, res) => {
    dispatch(req, res, deps).then((matched) => {
      if (!matched && !res.headersSent) sendJson(res, 404, { error: 'not found' });
    }).catch((err) => {
      log.error('unhandled error in HTTP handler', err);
      if (!res.headersSent) respondUnhandledError(res, err);
    });
  });

  server.listen(deps.port, () => {
    log.info(`orchestrator HTTP server listening on :${deps.port}`);
  });

  return server;
}

/**
 * @file orchestrator/src/server/http/routes/route.ts
 * @stamp 2026-11-06
 * @architectural-role Pure Function — the route descriptor and its matcher
 * @description
 * A route is a predicate plus a handler, and order in the composed registry is the precedence:
 * the first route whose predicate passes owns the request.
 *
 * The predicate is a closure rather than a declarative {method, path} shape because this server's
 * matching rules are genuinely not uniform — some routes compare the raw `req.url` exactly (so any
 * query string is a mismatch), some accept an optional query string, some are prefixes, and a few
 * need a regular expression on the path. A single declarative matcher would have to treat them all
 * the same, and every such simplification is a silent behaviour change on at least one route.
 *
 * Matching is on `req.url`, never a parsed pathname: the Google OAuth callbacks and the SPA root
 * depend on the query string being part of the comparison.
 *
 * `HttpRequest` narrows `IncomingMessage.url` to a string. Node always sets it for a request that
 * arrived over the wire, and the handlers' `split`/`startsWith` calls depend on that being a
 * compile-time fact rather than an optional check repeated at every use.
 *
 * `route()` coerces the predicate's result, so a fragment can write a plain `&&` chain (whose type
 * may include `undefined` from an optional chain) without wrapping it in `Boolean(...)` by hand.
 *
 * @api-declaration
 * route(matches, run) — one route; `matches` receives the narrowed request
 * routeMatches(req, route) — the registry's own predicate, exposed for callers that need it
 * Route, RouteHandler, HttpRequest — the types every route family exports against
 *
 * @contract
 *   assertions:
 *     purity:          pure (no IO; the handlers it describes are not)
 *     state_ownership: []
 *     external_io:     []
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { HttpServerDeps } from '../deps.js';

/** A server request always carries a url; narrowing it once here keeps every handler free of
 *  `req.url?.` ceremony for something that cannot actually be absent. */
export type HttpRequest = IncomingMessage & { url: string };

export type RouteHandler = (
  req: HttpRequest,
  res: ServerResponse,
  deps: HttpServerDeps,
) => Promise<void>;

export interface Route {
  /** First-match predicate. Order in the registry is the precedence. */
  matches(req: HttpRequest): boolean;
  run: RouteHandler;
}

export function route(
  matches: (req: HttpRequest) => unknown,
  run: RouteHandler,
): Route {
  return { matches: (req) => Boolean(matches(req)), run };
}

export function routeMatches(req: HttpRequest, candidate: Route): boolean {
  return candidate.matches(req);
}

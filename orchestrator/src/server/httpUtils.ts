/**
 * @file orchestrator/src/server/httpUtils.ts
 * @stamp 2026-11-19
 * @architectural-role IO Wrapper — shared HTTP plumbing for the orchestrator's server surface
 * @description
 * The generic request/response helpers that used to live at the top of httpServer.ts and are now
 * shared by every handler module extracted from it: body reading with the size cap, the two auth
 * paths (Cloudflare Access identity first, then the Bearer API key / static admin key — see
 * httpServer.ts's own preamble for the reasoning), JSON responses, and static-file serving for the
 * built frontend SPA.
 *
 * readJsonBody throws two named classes rather than an opaque error — JsonBodyTooLargeError over
 * the cap, JsonBodyParseError for malformed JSON — so callers can distinguish "too big" (413) from
 * "not JSON" (400). Every route answers both through sendBodyReadError, and the server's last
 * resort repeats the same mapping, so it lives in one place instead of being re-derived (and
 * re-forgotten) at each of the ~48 call sites.
 *
 * decodePathSegment is the one safe way to unescape a path segment: decodeURIComponent throws a
 * URIError on a malformed escape like `%`, and a thrown URIError anywhere below dispatch becomes a
 * dishonest 500 for what is simply a bad URL.
 *
 * This module owns no routes and no policy. It deliberately does not know which endpoints exist;
 * it only knows how a request is read and how a response is written.
 *
 * @api-declaration
 * readJsonBody(req) — drains and JSON-parses a request body ({} when empty); throws
 *   JsonBodyTooLargeError over the cap and JsonBodyParseError on malformed JSON
 * sendBodyReadError(res, err) — the one answer for an unreadable body: 413 over the cap, 400 for
 *   malformed JSON, anything else re-thrown to the server's last resort; every route's body-read
 *   catch calls this
 * decodePathSegment(value) — decodeURIComponent, or undefined when the escape is malformed
 * MAX_JSON_BODY_BYTES — the JSON body cap (40MB); also where a test should read it from
 * authenticate(req, apiKeys, accessIdentity) — resolves a user_id via Access then Bearer key
 * isAdminAuthorized(req, adminApiKey, accessIdentity, isMemberAdmin) — the admin gate: an admin
 *   Access identity, or the static break-glass key (which works alongside an Access header)
 * sendJson(res, status, body) — one JSON response, content-length set
 * serveStaticFile(res, filePath) — 200 with the right content-type, 404 on read failure
 * FRONTEND_DIST_DIR — where the built frontend/ SPA lands at Docker build time
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads request bodies, writes responses, reads the filesystem)
 *     state_ownership: []
 *     external_io:     [inbound HTTP, the frontend dist/ directory]
 */

import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname } from 'node:path';
import type { AccessIdentityResolver } from '../io/accessIdentity.js';
import type { ApiKeyStore } from './apiKeyStore.js';

// Uncapped until Stage 5 (images/vision) — a chat-completions body carrying several base64-encoded
// images is the first realistic way this could balloon; everything else here is chat text, which
// never approached a size worth guarding against. Generous enough for MAX_IMAGES_PER_TURN images
// at openai.ts's own MAX_IMAGE_BYTES ceiling, plus normal chat text/attachments Markdown.
// Exported so a verification fixture can stream just past the cap without hard-coding 40MB.
export const MAX_JSON_BODY_BYTES = 40 * 1024 * 1024;

export class JsonBodyTooLargeError extends Error {
  constructor(public readonly maxBytes: number) {
    super(`request body exceeded ${maxBytes} bytes`);
  }
}

/** The body arrived but was not JSON. A class rather than the raw SyntaxError so a route's catch
 *  (or the server's last resort) can tell a client mistake from a genuine internal throw, and
 *  answer 400 rather than 500. */
export class JsonBodyParseError extends Error {
  constructor() {
    super('request body is not JSON');
  }
}

/** The one answer for a body that could not be read. Two failures reach a route's catch — the cap
 *  (JsonBodyTooLargeError) and malformed JSON (JsonBodyParseError) — and they are different
 *  answers: a body over the cap is a 413 whatever route it arrived on, while genuinely unparseable
 *  JSON stays the route's own 400. Putting that rule here is what makes it true for all ~48
 *  readJsonBody call sites rather than only the handful that remembered to special-case the cap.
 *
 *  Anything else is rethrown rather than flattened into that 400: a read that failed for a reason
 *  nobody predicted is an internal error, and the server's last resort logs it as one
 *  (principles.md §11) instead of blaming the caller's JSON. */
export function sendBodyReadError(res: ServerResponse, err: unknown): void {
  if (err instanceof JsonBodyTooLargeError) {
    sendJson(res, 413, { error: `request body exceeds the ${Math.floor(err.maxBytes / (1024 * 1024))}MB limit` });
    return;
  }
  if (err instanceof JsonBodyParseError) {
    sendJson(res, 400, { error: 'expected a JSON request body' });
    return;
  }
  throw err;
}

/** decodeURIComponent for one path segment, returning undefined instead of throwing URIError on a
 *  malformed percent escape (`/v1/chats/%`). A pure wrapper: every valid segment decodes exactly
 *  as it did before. Callers map undefined to their own not-found/invalid answer. */
export function decodePathSegment(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

export async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    totalBytes += (chunk as Buffer).length;
    if (totalBytes > MAX_JSON_BODY_BYTES) throw new JsonBodyTooLargeError(MAX_JSON_BODY_BYTES);
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    // Named, so a route that forgot its own catch (or the server's last resort) can still answer
    // 400 for malformed JSON instead of mislabelling the caller's mistake as an internal error.
    throw new JsonBodyParseError();
  }
}

export async function authenticate(
  req: IncomingMessage,
  apiKeys: ApiKeyStore,
  accessIdentity: AccessIdentityResolver,
): Promise<string | undefined> {
  const accessJwt = req.headers['cf-access-jwt-assertion'];
  if (typeof accessJwt === 'string') {
    const userId = await accessIdentity.userIdForAccessJwt(accessJwt);
    if (userId) return userId;
  }

  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return undefined;
  return apiKeys.userIdForKey(header.slice('Bearer '.length));
}

// Two doors, deliberately different in kind (db/migrations/0097_user_admin_email.sql):
//
//   1. The static DIBBLER_ADMIN_API_KEY is the operator door and is always admin. It is the
//      bootstrap path — the one that still works when no member is flagged, when the Access policy
//      or the members table is misconfigured, and for non-browser automation. That is what makes
//      flagging the first admin safe: you can always get back in to unflag yourself.
//   2. A Cloudflare Access identity must resolve to a member who is an admin (users.is_admin,
//      open-until-configured via io/users.ts's isAdminIn). Access is the real authentication gate;
//      this is the authorization question on top of it, and answering it is what stops "anyone the
//      household lets in" from silently being "anyone who can rotate every provider credential".
//
// `isMemberAdmin` is optional so a caller (or a verification fixture) that never exercises the
// Access-admin path keeps the pre-0097 behaviour of trusting any resolvable Access identity. The
// real server always supplies it (index.ts).
//
// A plain === on the key would leak timing information about how many leading bytes of the
// presented key matched the real one — this key alone can rotate every other credential in the
// system, worth the extra care even though apiKeyStore.ts's per-household-member check doesn't
// bother.
export async function isAdminAuthorized(
  req: IncomingMessage,
  adminApiKey: string,
  accessIdentity: AccessIdentityResolver,
  isMemberAdmin?: (userId: string) => Promise<boolean>,
): Promise<boolean> {
  const accessJwt = req.headers['cf-access-jwt-assertion'];
  if (typeof accessJwt === 'string') {
    const userId = await accessIdentity.userIdForAccessJwt(accessJwt);
    if (userId) {
      // A failed lookup answers false, same caution as /v1/whoami's flags: an unavailable flag
      // must not read as "admin".
      const memberIsAdmin = isMemberAdmin ? await isMemberAdmin(userId).catch(() => false) : true;
      if (memberIsAdmin) return true;
    }
  }

  // The static admin key is checked even when a Cf-Access header is present and did not resolve to
  // an admin. A browser behind Access sends that header on every request, so an operator signed in
  // as a member who is not flagged — the exact situation this key exists to repair — would
  // otherwise be told their key is invalid.
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return false;
  const presented = Buffer.from(header.slice('Bearer '.length));
  const expected = Buffer.from(adminApiKey);
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

// Where the built frontend/ SPA lands at Docker build time (Dockerfile: npm run build
// --workspace=@dibbler/frontend), resolved the same way index.ts resolves pluginsDir.
export const FRONTEND_DIST_DIR = new URL('../../../frontend/dist', import.meta.url).pathname;

/**
 * The SPA's CSP. It exists mainly because foliate-js renders an untrusted EPUB in an iframe that
 * must carry `allow-same-origin allow-scripts` for WebKit's event handling to work; without a
 * document policy, a malicious downloaded book could execute in Dibbler's origin. `script-src
 * 'self'` is inherited by the blob: document foliate creates, so the book's own scripts are
 * blocked while its CSS and images still load. The rest is the tightest set the app needs:
 * inline styles for React/book CSS, blob/data for book images and audio, and a blob worker for
 * PDF.js. `unsafe-eval` is there for Vega's expression compiler, which uses the Function
 * constructor; it does not help a book, because no book script can run at all (no inline scripts,
 * and blob: is deliberately absent from script-src). No remote hosts are allowed.
 */
export const SPA_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval'",
  "style-src 'self' blob: 'unsafe-inline'",
  // https: preserves the app's existing markdown/remote-image behaviour; book scripts are still
  // blocked, and a bundled EPUB image travels as blob/data and is covered by the same list.
  "img-src 'self' data: blob: https:",
  "font-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "frame-src 'self' blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const STATIC_CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export async function serveStaticFile(
  res: ServerResponse,
  filePath: string,
  extraHeaders: Record<string, string> = {},
): Promise<void> {
  try {
    const content = await readFile(filePath);
    const contentType = STATIC_CONTENT_TYPES[extname(filePath)] ?? 'application/octet-stream';
    res.writeHead(200, {
      'content-type': contentType,
      'content-length': content.length,
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    });
    res.end(content);
  } catch {
    sendJson(res, 404, { error: 'not found' });
  }
}

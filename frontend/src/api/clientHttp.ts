/**
 * @file frontend/src/api/clientHttp.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — the shared fetch plumbing every browser API module goes through
 * @description
 * The two error/auth primitives and the two JSON request helpers the rest of frontend/src/api/client*
 * uses. ApiError is the one error type callers catch; parseErrorBody extracts the server's
 * `{error}` message and falls back to statusText; authHeaders builds the bearer header (and
 * returns {} under Cloudflare Access SSO, where no manual key exists).
 *
 * jsonRequest and adminJson are deliberately thin: they exist so no endpoint module has to repeat
 * fetch + content-type + JSON.stringify + !ok handling, and so error handling stays identical
 * across every family. They do no endpoint-specific reasoning and know no paths.
 *
 * @api-declaration
 * ApiError — thrown for every non-ok response unless a function documents otherwise
 * parseErrorBody(res) — the server's error string, never throws
 * authHeaders(apiKey) — { authorization } or {}
 * jsonRequest(path, apiKey, init?) — household/user-authenticated JSON request
 * adminJson(path, adminKey, init?) — admin-key JSON request; same shape as jsonRequest
 *
 * @contract
 *   assertions:
 *     purity:          impure — every function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function parseErrorBody(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    return body.error ?? res.statusText;
  } catch {
    return res.statusText;
  }
}

export function authHeaders(apiKey: string | null): Record<string, string> {
  return apiKey ? { authorization: `Bearer ${apiKey}` } : {};
}

export async function jsonRequest<T>(path: string, apiKey: string | null, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? 'GET',
    headers: { ...authHeaders(apiKey), ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<T>;
}

export async function adminJson<T>(
  path: string,
  adminKey: string | null,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? 'GET',
    headers: {
      ...authHeaders(adminKey),
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<T>;
}

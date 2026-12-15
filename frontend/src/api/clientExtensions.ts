/**
 * @file frontend/src/api/clientExtensions.ts
 * @stamp 2026-11-12
 * @architectural-role IO Wrapper — the Extensions tab's read, and a member setting their own secret
 * @description
 * `GET /v1/extensions` is member-scoped: every authenticated person can see which add-ons are
 * installed, whether each is working, and what it needs. `PUT /v1/me/credentials/:name` stores one
 * member secret that a package declares with `write: 'form'`; the server refuses any name that no
 * running package offers that way, and it always writes for the caller.
 *
 * No admin key is involved in either. That is the point of the surface: whether the Email add-on is
 * working is not a secret, and a member's own token is theirs to set (docs/extensions.md §5).
 *
 * @api-declaration
 * getExtensions(apiKey) — the catalogue
 * setMyCredential(name, value, apiKey) — store this member's own value
 *
 * @contract
 *   assertions:
 *     purity:          impure — every function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

import { jsonRequest } from './clientHttp';
import type { ExtensionsResponse } from './types';

export async function getExtensions(apiKey: string | null): Promise<ExtensionsResponse> {
  return jsonRequest<ExtensionsResponse>('/v1/extensions', apiKey);
}

export async function setMyCredential(
  name: string,
  value: string,
  apiKey: string | null,
): Promise<{ configured: boolean; name: string; pluginId: string }> {
  return jsonRequest<{ configured: boolean; name: string; pluginId: string }>(
    `/v1/me/credentials/${encodeURIComponent(name)}`,
    apiKey,
    { method: 'PUT', body: { value } },
  );
}

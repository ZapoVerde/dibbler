/**
 * @file frontend/src/api/clientGithub.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — the caller's own GitHub token and write switch
 * @description
 * User-scoped GitHub credential routes, not the admin credential store. The token is validated
 * against GitHub before it is stored encrypted for this user; disconnecting also turns writes off
 * server-side so a later token cannot inherit an old opt-in.
 *
 * @api-declaration
 * getGithubCredential, setGithubCredential, deleteGithubCredential, setGithubWriteEnabled
 *
 * @contract
 *   assertions:
 *     purity:          impure — every function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

import { jsonRequest } from './clientHttp';
import type { GithubCredentialStatus } from './types';

/** The caller's own GitHub token status — user-scoped, not the admin credential store. */
export async function getGithubCredential(apiKey: string | null): Promise<GithubCredentialStatus> {
  return jsonRequest<GithubCredentialStatus>('/v1/github/credential', apiKey);
}

/** Validates the token against GitHub, then stores it encrypted for this user only. */
export async function setGithubCredential(
  token: string,
  apiKey: string | null,
): Promise<GithubCredentialStatus> {
  return jsonRequest<GithubCredentialStatus>('/v1/github/credential', apiKey, {
    method: 'POST',
    body: { token },
  });
}

export async function deleteGithubCredential(apiKey: string | null): Promise<GithubCredentialStatus> {
  return jsonRequest<GithubCredentialStatus>('/v1/github/credential', apiKey, { method: 'DELETE' });
}

/** Turn this user's GitHub write switch on or off. Disconnecting a token also turns writes off
 *  server-side, so a later token cannot inherit an old opt-in. */
export async function setGithubWriteEnabled(
  enabled: boolean,
  apiKey: string | null,
): Promise<{ writeEnabled: boolean }> {
  return jsonRequest<{ writeEnabled: boolean }>('/v1/github/write', apiKey, {
    method: 'PUT',
    body: { enabled },
  });
}

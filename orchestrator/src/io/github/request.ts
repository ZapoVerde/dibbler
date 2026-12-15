/**
 * @file orchestrator/src/io/github/request.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the authenticated GitHub REST transport
 * @description
 * The one seam every GitHub call goes through, moved verbatim out of io/github.ts when that file
 * outgrew the §10 budget. It builds the per-invocation headers from the caller's personal access
 * token, appends query parameters, and turns a non-2xx response into GithubApiError carrying
 * GitHub's own message plus a status-specific hint. It reasons about nothing else: reads and
 * writes decide what path to ask for.
 *
 * Reads and writes deliberately retry differently. A GET goes through fetchWithRetry, absorbing
 * the stale-keep-alive-socket failure that long-lived Node processes see. A mutation does not: if
 * the request reached GitHub and only the response was lost, a retry could create a duplicate
 * issue, comment, branch, or release. Mutations therefore use one plain fetch and, on a thrown
 * failure, report that the outcome is unknown rather than guessing.
 *
 * @api-declaration
 * createGithubRequest(token) -> GithubRequest — one call per REST operation; GET retries, every
 *   other method sends exactly once; 204 resolves to undefined; no token is stored module-wide
 *   (GitHub credentials are per-user, docs/principles.md §4).
 *
 * @contract
 *   assertions:
 *     purity:          impure (network calls to api.github.com)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import { fetchWithRetry } from '../httpRetry.js';
import { log } from '../logger.js';
import { summarizeError } from '../../util/errorSummary.js';
import { GithubApiError } from './types.js';
import type {
  GithubHttpMethod,
  GithubRequest,
  GithubRequestOptions,
} from './types.js';

const API_BASE = 'https://api.github.com';

export function createGithubRequest(token: string): GithubRequest {
  const baseHeaders = {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'dibbler-github-connector',
  };

  return async <T>(
    method: GithubHttpMethod,
    path: string,
    options: GithubRequestOptions = {},
  ): Promise<T> => {
    const url = new URL(`${API_BASE}${path}`);
    for (const [key, value] of Object.entries(options.params ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const headers: Record<string, string> = { ...baseHeaders };
    const init: RequestInit = { method, headers };
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }

    let response: Response;
    if (method === 'GET') {
      response = await fetchWithRetry(url.toString(), init);
    } else {
      try {
        response = await fetch(url.toString(), init);
      } catch (err) {
        const detail = summarizeError(err);
        log.warn(`github: ${method} ${path} failed before a response — outcome unknown: ${detail}`);
        throw new Error(
          `GitHub ${method} ${path} did not receive a response — the action may or may not have been applied: ${detail}`,
        );
      }
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let detail = text;
      try {
        detail = (JSON.parse(text) as { message?: string }).message ?? text;
      } catch {
        // GitHub returned a non-JSON error body; the raw text is still the useful detail.
      }
      const suffix =
        response.status === 401
          ? ' — the personal access token is invalid or expired'
          : response.status === 403
            ? ' — the token may lack the required scope or permission, or the rate limit was hit'
            : response.status === 404
              ? ' — the repository, path, or number does not exist or is not visible to this token'
              : response.status === 409
                ? ' — the action conflicts with the current repository state'
                : response.status === 405
                  ? ' — the pull request is not mergeable (checks, conflicts, or branch protection)'
                  : response.status === 422
                  ? ' — GitHub rejected the request as invalid (for example a missing sha, a protected branch, or an invalid field)'
                  : '';
      const message = `GitHub API error ${response.status}${suffix}: ${detail || response.statusText}`;
      log.warn(`github: ${method} ${path} failed: ${message}`);
      throw new GithubApiError(response.status, message);
    }

    if (method !== 'GET') log.info(`github: ${method} ${path} ok`);
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  };
}

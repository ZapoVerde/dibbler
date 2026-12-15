/**
 * @file orchestrator/src/io/github/githubClient.ts
 * @stamp 2026-11-10
 * @architectural-role Orchestrator — composition root for the GitHub client's read and write halves
 * @description
 * Wires one transport, the read wrapper, and the write wrapper into the single GithubClient the
 * public type declares. This file holds no REST paths, headers, or state: every method is
 * implemented by read.ts or write.ts, and the composition is the same one the pre-split
 * createGithubClient performed inline. It exists so io/github.ts can remain a pure re-export
 * façade at that path after the size split.
 *
 * A client is still cheap and per-invocation. The token arrives from io/userCredentials.ts and is
 * captured by the request closure built here; nothing is stored module-wide, because GitHub
 * credentials are per-user (docs/principles.md §4).
 *
 * @api-declaration
 * createGithubClient({ token }) -> GithubClient — identical in shape and behaviour to the
 *   pre-split function of the same name.
 *
 * @contract
 *   assertions:
 *     purity:          pure composition; the halves it returns are impure (GitHub IO)
 *     state_ownership: []
 *     external_io:     []
 */

import { createGithubReadClient } from './read.js';
import { createGithubRequest } from './request.js';
import type { GithubClient, GithubClientConfig } from './types.js';
import { createGithubWriteClient } from './write.js';

export function createGithubClient(config: GithubClientConfig): GithubClient {
  const request = createGithubRequest(config.token);
  return {
    ...createGithubReadClient(request),
    ...createGithubWriteClient(request),
  };
}

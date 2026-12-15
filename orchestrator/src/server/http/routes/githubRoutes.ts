/**
 * @file orchestrator/src/server/http/routes/githubRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role Orchestrator — the caller's own GitHub credential and write switch
 * @description
 * /v1/github/credential (GET/POST/DELETE) and PUT /v1/github/write. User-scoped rather than
 * admin-gated, because a personal access token grants access to one person's repositories rather
 * than the workspace's; the handlers in server/githubRoutes.ts resolve the caller themselves.
 *
 * @api-declaration
 * githubRoutes() — the four /v1/github routes
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import {
  handleGithubCredentialDelete,
  handleGithubCredentialGet,
  handleGithubCredentialSet,
  handleGithubWriteSet,
} from '../../githubRoutes.js';
import { route, type Route } from './route.js';

export function githubRoutes(): Route[] {
  return [
    route(
      (req) =>
        (req.method === 'GET' || req.method === 'POST' || req.method === 'DELETE') &&
        req.url === '/v1/github/credential',
      async (req, res, deps) => {
        if (req.method === 'GET') await handleGithubCredentialGet(req, res, deps);
        else if (req.method === 'POST') await handleGithubCredentialSet(req, res, deps);
        else await handleGithubCredentialDelete(req, res, deps);
      },
    ),
    route(
      (req) =>
        req.method === 'PUT' && req.url === '/v1/github/write',
      async (req, res, deps) => {
        await handleGithubWriteSet(req, res, deps);
      },
    ),
  ];
}

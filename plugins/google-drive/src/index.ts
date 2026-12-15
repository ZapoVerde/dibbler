/**
 * @file plugins/google-drive/src/index.ts
 * @stamp 2026-11-22
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * The contract orchestrator/pluginLoader.ts expects: an `info` object, an async `registerTools`,
 * and an async `registerRoutes` for the Extensions panel's overview/settings endpoints.
 *
 * Drive is a per-member Google grant, like Gmail and Calendar, but unlike them it is an add-on
 * package: an install that does not want chat to reach a drive can leave the checkbox off. The
 * OAuth half stays in core (`io/googleDrive.ts`, `io/userIntegrations.ts` and the
 * `/v1/me/integrations/drive` routes) because the consent callback, the deployment client id/secret
 * and the encrypted per-member refresh token are shared infrastructure, not package state. The
 * package receives a resolved client per call and owns only the tool surface.
 *
 * Registration is unconditional, like GitHub's: credentials are per member and registration happens
 * once at boot, so there is no single boot-time token whose absence could justify disabling the
 * tools for everyone. Each handler fails with an actionable "connect Drive" message instead.
 *
 * Writes are offered only after the member's own switch is on (clientForContext.ts), so being
 * handed the tools is never the same thing as being allowed to change a drive.
 *
 * @api-declaration
 * info — plugin identity and the one declared per-member setting
 * registerTools(deps) — the read and write Drive tools
 * registerRoutes(deps) — /v1/google-drive/overview and /v1/google-drive/settings
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs tools and routes that perform network and DB IO)
 *     state_ownership: []
 *     external_io:     [Google Drive API, Postgres, via the resolved dependencies]
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import type { Route } from '@dibbler/orchestrator/route';
import { createReadTools } from './readTools.js';
import { createWriteTools } from './writeTools.js';
import { driveRoutes } from './routes/driveRoutes.js';

export const info = {
  id: 'google-drive',
  name: 'Google Drive',
  description:
    'Manage the connected account\'s own Google Drive: storage report, file search and reading, folders, text uploads, moves, trash, deletion and sharing.',
  config: [
    {
      key: 'google_drive_write_enabled',
      kind: 'toggle' as const,
      scope: 'member' as const,
      required: false,
      label: 'Allow Google Drive changes',
      help: 'Upload, move, rename, trash, delete and share. Off by default; reads work without it.',
      default: false,
      // The Extensions panel is the control; a generic toggle row would be a second copy.
      memberVisible: 'hidden' as const,
    },
  ],
  version: '1.0.0',
  // Opted into the Settings checkbox: an install may not want chat to reach a drive at all.
  // Default-off, matching the other outside-account packages.
  checkbox: true,
  surfaces: {
    tools: true,
    routeFamilies: ['google-drive'],
  },
  apiVersion: '1',
};

export async function registerTools(deps: PluginDeps): Promise<RegisteredTool[]> {
  const driveForUser = (userId: string) => deps.userIntegrations.googleDrive(userId);
  return [...createReadTools(driveForUser), ...createWriteTools(driveForUser)];
}

export async function registerRoutes(deps: PluginDeps): Promise<Route[]> {
  return driveRoutes({
    authn: deps.authn,
    userIntegrations: deps.userIntegrations,
    userIntegrationSettings: deps.userIntegrationSettings,
  });
}

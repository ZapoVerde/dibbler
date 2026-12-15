/**
 * @file plugins/google-drive/src/routes/driveRoutes.ts
 * @stamp 2026-11-22
 * @architectural-role Orchestrator — the Google Drive Extensions panel's own two endpoints
 * @description
 * The panel needs data a chat tool cannot give it cheaply: the storage report refreshed on open,
 * and the member's write switch. Both routes resolve the caller through the host's authn and then
 * use only this package's captured dependencies, never the host's dependency bag.
 *
 *   GET  /v1/google-drive/overview  — connection state, account, quota, largest files, write switch
 *   POST /v1/google-drive/settings  — { writeEnabled: boolean }
 *
 * There is no connect/disconnect route here. The OAuth grant is core's `/v1/me/integrations/drive`
 * family (signed state, encrypted token, per-member RLS); duplicating it in a package would put a
 * second writer on the same credential row for no gain. The panel calls those paths directly.
 *
 * @api-declaration
 * driveRoutes(deps) — the /v1/google-drive family
 * DriveRouteDeps — authn, the per-member Drive resolver, the integration-settings store
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import type { IncomingMessage } from 'node:http';
import type { GoogleDriveAbout } from '@dibbler/orchestrator/google-drive';
import type { PluginAuthn } from '@dibbler/orchestrator/plugin-loader';
import type { UserIntegrationResolver } from '@dibbler/orchestrator/user-integrations';
import type { UserIntegrationSettingsStore } from '@dibbler/orchestrator/user-integration-settings';
import { readJsonBody, sendBodyReadError, sendJson } from '@dibbler/orchestrator/http-utils';
import { route, type Route } from '@dibbler/orchestrator/route';

export interface DriveRouteDeps {
  authn?: PluginAuthn;
  userIntegrations: UserIntegrationResolver;
  userIntegrationSettings: UserIntegrationSettingsStore;
}

const OVERVIEW_PATH = '/v1/google-drive/overview';
const SETTINGS_PATH = '/v1/google-drive/settings';

function pathOf(url: string): string {
  return url.split('?')[0];
}

async function resolveUser(req: IncomingMessage, authn: PluginAuthn | undefined): Promise<string | undefined> {
  return authn ? authn.resolveUserId(req) : undefined;
}

export function driveRoutes(deps: DriveRouteDeps): Route[] {
  return [
    route(
      (req) => req.method === 'GET' && pathOf(req.url) === OVERVIEW_PATH,
      async (req, res) => {
        const userId = await resolveUser(req, deps.authn);
        if (!userId) {
          sendJson(res, 401, { error: 'missing or unrecognized API key' });
          return;
        }

        const [writeValue, client] = await Promise.all([
          deps.userIntegrationSettings.get(userId, 'google_drive_write_enabled'),
          deps.userIntegrations.googleDrive(userId),
        ]);
        const writeEnabled = writeValue === 'true';
        if (!client) {
          sendJson(res, 200, { connected: false, writeEnabled });
          return;
        }

        // `getAbout` is the first real Google call. If the project has not enabled the Drive API,
        // or the grant cannot mint an access token, this is where it surfaces — and a bare 500
        // ("internal error") hides the one sentence that says how to fix it. Return the Google
        // message through the panel's normal error path instead.
        let about: GoogleDriveAbout;
        try {
          about = await client.getAbout();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, 502, { error: message });
          return;
        }
        // The largest list is a convenience; quota is the answer the panel promises, so a failed
        // listing must not turn the whole overview into an error.
        let largest: unknown[] = [];
        let largestError: string | undefined;
        try {
          const result = await client.listFiles({
            query: 'trashed = false',
            orderBy: 'quotaBytesUsed desc',
            pageSize: 10,
          });
          largest = result.files.map((file) => ({
            id: file.id,
            name: file.name,
            mimeType: file.mimeType,
            sizeBytes: file.size,
            modifiedTime: file.modifiedTime,
            webViewLink: file.webViewLink,
          }));
        } catch (err) {
          largestError = err instanceof Error ? err.message : String(err);
        }

        const { quota } = about;
        sendJson(res, 200, {
          connected: true,
          writeEnabled,
          account: { emailAddress: about.emailAddress, displayName: about.displayName },
          quota,
          usedPercent: quota.limit ? Math.round((quota.usage / quota.limit) * 1000) / 10 : null,
          largestFiles: largest,
          ...(largestError ? { largestFilesError: largestError } : {}),
        });
      },
    ),

    route(
      (req) => req.method === 'POST' && pathOf(req.url) === SETTINGS_PATH,
      async (req, res) => {
        const userId = await resolveUser(req, deps.authn);
        if (!userId) {
          sendJson(res, 401, { error: 'missing or unrecognized API key' });
          return;
        }
        let raw: unknown;
        try {
          raw = await readJsonBody(req);
        } catch (err) {
          sendBodyReadError(res, err);
          return;
        }
        const body = (raw ?? {}) as Record<string, unknown>;
        if (typeof body.writeEnabled !== 'boolean') {
          sendJson(res, 400, { error: 'expected { writeEnabled: boolean }' });
          return;
        }
        await deps.userIntegrationSettings.set(
          userId,
          'google_drive_write_enabled',
          body.writeEnabled ? 'true' : 'false',
        );
        sendJson(res, 200, { writeEnabled: body.writeEnabled });
      },
    ),
  ];
}

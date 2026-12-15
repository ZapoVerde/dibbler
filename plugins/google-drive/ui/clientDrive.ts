/**
 * @file plugins/google-drive/ui/clientDrive.ts
 * @stamp 2026-11-22
 * @architectural-role IO Wrapper — the Drive panel's four HTTP calls
 * @description
 * The panel reads the overview from the package's own route, toggles the write switch there, and
 * uses core's `/v1/me/integrations/drive` family for consent and disconnect. Keeping the wire
 * shapes beside the calls is what lets the package stay self-contained: the shell never imports
 * Drive's types, and no build-time registry has to learn about a new response shape.
 *
 * @api-declaration
 * DriveQuota, DriveOverview — the overview route's response
 * getDriveOverview(apiKey), setDriveWriteEnabled(apiKey, enabled),
 * getDriveAuthUrl(apiKey), disconnectDrive(apiKey)
 *
 * @contract
 *   assertions:
 *     purity:          impure — every function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

import { jsonRequest } from '@dibbler/frontend/api/clientHttp';

export interface DriveQuota {
  limit: number | null;
  usage: number;
  usageInDrive: number;
  usageInDriveTrash: number;
}

export interface DriveLargestFile {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number | null;
  modifiedTime: string | null;
  webViewLink: string | null;
}

export interface DriveOverview {
  connected: boolean;
  writeEnabled: boolean;
  account?: { emailAddress: string | null; displayName: string | null };
  quota?: DriveQuota;
  usedPercent?: number | null;
  largestFiles?: DriveLargestFile[];
  largestFilesError?: string;
}

export async function getDriveOverview(apiKey: string | null): Promise<DriveOverview> {
  return jsonRequest<DriveOverview>('/v1/google-drive/overview', apiKey);
}

export async function setDriveWriteEnabled(
  apiKey: string | null,
  writeEnabled: boolean,
): Promise<boolean> {
  const body = await jsonRequest<{ writeEnabled: boolean }>('/v1/google-drive/settings', apiKey, {
    method: 'POST',
    body: { writeEnabled },
  });
  return body.writeEnabled;
}

export async function getDriveAuthUrl(apiKey: string | null): Promise<string> {
  const body = await jsonRequest<{ url: string }>('/v1/me/integrations/drive/auth-url', apiKey);
  return body.url;
}

export async function disconnectDrive(apiKey: string | null): Promise<void> {
  await jsonRequest('/v1/me/integrations/drive', apiKey, { method: 'DELETE' });
}

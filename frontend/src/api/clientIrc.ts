/**
 * @file frontend/src/api/clientIrc.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — IRC settings, status, download history and connection setup
 * @description
 * Both halves of the IRC surface: the deployment status/download routes and the settings and
 * quick-select connection routes. downloadIrcFile is the one byte route; a 410 is returned as a
 * missing file rather than thrown, because it is the state the Downloads tab offers Retry for.
 *
 * The settings and connection routes are member-scoped, not admin: they edit non-secret household
 * values (server, port, TLS, nick, channel, command templates). The optional server password stays
 * a write-only credential on Settings → Credentials and never travels through here.
 *
 * @api-declaration
 * getIrcSettings, setIrcSettings, getIrcStatus, listIrcDownloads, downloadIrcFile,
 * listIrcConnections, createIrcConnection, updateIrcConnection, deleteIrcConnection,
 * activateIrcConnection
 *
 * @contract
 *   assertions:
 *     purity:          impure — every function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

import { ApiError, authHeaders, jsonRequest, parseErrorBody } from './clientHttp';
import type { IrcConnection, IrcConnectionList, IrcConnectionPatch, IrcDownloadList, IrcSettings, IrcSettingsPatch, IrcStatus } from './types';

export async function getIrcSettings(apiKey: string | null): Promise<IrcSettings> {
  return jsonRequest<IrcSettings>('/v1/irc-settings', apiKey);
}

export async function setIrcSettings(
  patch: IrcSettingsPatch,
  apiKey: string | null,
): Promise<IrcSettings> {
  return jsonRequest<IrcSettings>('/v1/irc-settings', apiKey, { method: 'POST', body: patch });
}

export async function getIrcStatus(apiKey: string | null): Promise<IrcStatus> {
  const res = await fetch('/v1/irc-status', { headers: authHeaders(apiKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<IrcStatus>;
}

/** The Downloads tab's history. Newest first; the row survives its file's expiry. */
export async function listIrcDownloads(apiKey: string | null): Promise<IrcDownloadList> {
  const res = await fetch('/v1/irc-downloads', { headers: authHeaders(apiKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<IrcDownloadList>;
}

/** A 410 means the row exists but the bytes are gone — exactly the state the tab offers Retry for,
 *  so it is returned rather than thrown. */
export async function downloadIrcFile(
  id: string,
  apiKey: string | null,
): Promise<{ ok: true; blob: Blob; filename: string } | { ok: false; missing: boolean; error: string }> {
  const res = await fetch(`/v1/irc-downloads/${encodeURIComponent(id)}/file`, {
    headers: authHeaders(apiKey),
  });
  if (res.status === 410) {
    return { ok: false, missing: true, error: 'the file has expired or was removed' };
  }
  if (!res.ok) {
    return { ok: false, missing: false, error: await parseErrorBody(res) };
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="([^"]+)"/i);
  return {
    ok: true,
    blob: await res.blob(),
    filename: match?.[1] ?? 'download',
  };
}

/** The IRC Setup tab's quick select: named server + channel pairs. */
export async function listIrcConnections(apiKey: string | null): Promise<IrcConnectionList> {
  return jsonRequest<IrcConnectionList>('/v1/irc-connections', apiKey);
}

export async function createIrcConnection(
  patch: IrcConnectionPatch,
  apiKey: string | null,
): Promise<IrcConnection> {
  return jsonRequest<IrcConnection>('/v1/irc-connections', apiKey, { method: 'POST', body: patch });
}

export async function updateIrcConnection(
  id: string,
  patch: IrcConnectionPatch,
  apiKey: string | null,
): Promise<IrcConnection> {
  return jsonRequest<IrcConnection>(`/v1/irc-connections/${encodeURIComponent(id)}`, apiKey, {
    method: 'POST',
    body: patch,
  });
}

export async function deleteIrcConnection(id: string, apiKey: string | null): Promise<void> {
  await jsonRequest<{ deleted: boolean }>(`/v1/irc-connections/${encodeURIComponent(id)}`, apiKey, {
    method: 'DELETE',
  });
}

export async function activateIrcConnection(id: string, apiKey: string | null): Promise<void> {
  await jsonRequest<{ status: string }>(`/v1/irc-connections/${encodeURIComponent(id)}/activate`, apiKey, {
    method: 'POST',
    body: {},
  });
}

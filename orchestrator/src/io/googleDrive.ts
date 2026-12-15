/**
 * @file orchestrator/src/io/googleDrive.ts
 * @stamp 2026-11-22
 * @architectural-role IO Wrapper — Google Drive API v3 for one member's own drive
 * @description
 * The Drive counterpart to io/googleCalendar.ts and io/gmail: a per-member client built from the
 * household OAuth app (client id/secret) and that member's own refresh token. It is deliberately
 * instantiated per member through io/userIntegrations.ts, never once at boot, so one person's
 * file list is never reachable from another person's request.
 *
 * The surface is the full manage half of Drive, not a read-only mirror:
 *   - quota/about (used, limit, in-Drive, in-trash) for the storage report
 *   - list/search/get with a folder-tree query
 *   - read/export (Google Docs, Sheets and Slides are exported to text/CSV/plain)
 *   - folder create, text upload, rename, move, trash and permanent delete
 *   - permission list/create/remove for sharing
 *
 * Reads are capped: a chat tool that returns a 200 MB PDF as base64 would spend the workspace's
 * context for no reason. `readFile` returns metadata with `text: null` for binary content, and
 * truncates text past MAX_READ_CHARS. The Drive API itself is left as the place that enforces
 * sharing and ownership; this client never tries to widen what the member can already see.
 *
 * @api-declaration
 * createGoogleDriveClient(config) -> GoogleDriveClient | undefined — undefined unless all three
 *   config values are given
 *   .getAbout() -> GoogleDriveAbout
 *   .listFiles(params) -> { files, nextPageToken? }
 *   .getFile(fileId) -> GoogleDriveFile
 *   .readFile(fileId) -> GoogleDriveReadResult
 *   .createFolder(name, parentId?) -> GoogleDriveFile
 *   .uploadTextFile(input) -> GoogleDriveFile
 *   .updateFile(fileId, changes) -> GoogleDriveFile
 *   .deleteFile(fileId) -> void (permanent delete; use updateFile({trashed:true}) to trash)
 *   .listPermissions(fileId) -> GoogleDrivePermission[]
 *   .createPermission(fileId, input) -> GoogleDrivePermission
 *   .deletePermission(fileId, permissionId) -> void
 *
 * @contract
 *   assertions:
 *     purity:          impure (network calls)
 *     state_ownership: [the cached access token shared by this client]
 *     external_io:     [Google's OAuth token endpoint, the Drive API]
 */

import { createGoogleAccessTokenProvider, type GoogleAccessTokenConfig } from './googleOAuth.js';
import { fetchWithRetry } from './httpRetry.js';

const API_BASE = 'https://www.googleapis.com/drive/v3';
const UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3/files';
const MAX_READ_CHARS = 200_000;

const FILE_FIELDS = [
  'id',
  'name',
  'mimeType',
  'size',
  'createdTime',
  'modifiedTime',
  'webViewLink',
  'iconLink',
  'parents',
  'trashed',
  'owners(displayName,emailAddress)',
  'capabilities(canEdit,canShare,canDelete)',
].join(',');

const ABOUT_FIELDS = [
  'user(displayName,emailAddress)',
  'storageQuota(limit,usage,usageInDrive,usageInDriveTrash)',
].join(',');

/** Export targets for the Google-native types. A Google file has no bytes of its own. */
const NATIVE_EXPORTS: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
  'application/vnd.google-apps.presentation': 'text/plain',
  'application/vnd.google-apps.drawing': 'image/png',
};

export interface GoogleDriveQuota {
  /** null when the account has unlimited storage (Google omits the field). */
  limit: number | null;
  usage: number;
  usageInDrive: number;
  usageInDriveTrash: number;
}

export interface GoogleDriveAbout {
  emailAddress: string | null;
  displayName: string | null;
  quota: GoogleDriveQuota;
}

export interface GoogleDriveFile {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  createdTime: string | null;
  modifiedTime: string | null;
  webViewLink: string | null;
  iconLink: string | null;
  parents: string[];
  trashed: boolean;
  owners: Array<{ displayName: string | null; emailAddress: string | null }>;
  capabilities: { canEdit: boolean; canShare: boolean; canDelete: boolean };
}

export interface GoogleDriveFileList {
  files: GoogleDriveFile[];
  nextPageToken?: string;
}

export interface GoogleDriveReadResult {
  file: GoogleDriveFile;
  /** Text content when the file is textual (or a Google-native export); null for other binaries. */
  text: string | null;
  /** The MIME type the text was exported as, when it differs from the file's own. */
  exportedAs: string | null;
  truncated: boolean;
}

export interface GoogleDriveListParams {
  /** A Drive query, e.g. "'root' in parents and trashed = false". */
  query?: string;
  pageSize?: number;
  pageToken?: string;
  orderBy?: string;
}

export interface GoogleDriveUploadInput {
  name: string;
  /** UTF-8 text. Binary uploads are deliberately not a chat-tool capability. */
  content: string;
  mimeType: string;
  parentId?: string;
  /** Import as a Google Doc/Sheet/Slides instead of storing the bytes. */
  convertTo?: 'document' | 'spreadsheet' | 'presentation';
}

export interface GoogleDriveUpdateChanges {
  name?: string;
  addParents?: string;
  removeParents?: string;
  trashed?: boolean;
}

export interface GoogleDrivePermission {
  id: string;
  type: 'user' | 'group' | 'domain' | 'anyone';
  role: 'owner' | 'organizer' | 'fileOrganizer' | 'writer' | 'commenter' | 'reader';
  emailAddress: string | null;
  displayName: string | null;
  domain: string | null;
  allowFileDiscovery: boolean | null;
}

export interface GoogleDriveCreatePermissionInput {
  type: 'user' | 'group' | 'domain' | 'anyone';
  role: 'reader' | 'commenter' | 'writer';
  emailAddress?: string;
  domain?: string;
  sendNotificationEmail?: boolean;
}

export interface GoogleDriveClient {
  getAbout(): Promise<GoogleDriveAbout>;
  listFiles(params?: GoogleDriveListParams): Promise<GoogleDriveFileList>;
  getFile(fileId: string): Promise<GoogleDriveFile>;
  readFile(fileId: string): Promise<GoogleDriveReadResult>;
  createFolder(name: string, parentId?: string): Promise<GoogleDriveFile>;
  uploadTextFile(input: GoogleDriveUploadInput): Promise<GoogleDriveFile>;
  updateFile(fileId: string, changes: GoogleDriveUpdateChanges): Promise<GoogleDriveFile>;
  deleteFile(fileId: string): Promise<void>;
  listPermissions(fileId: string): Promise<GoogleDrivePermission[]>;
  createPermission(fileId: string, input: GoogleDriveCreatePermissionInput): Promise<GoogleDrivePermission>;
  deletePermission(fileId: string, permissionId: string): Promise<void>;
}

export type GoogleDriveClientConfig = GoogleAccessTokenConfig;

function isNative(mimeType: string): boolean {
  return mimeType in NATIVE_EXPORTS;
}

/** Drive query values are single-quoted, so an apostrophe in a file name has to be escaped. */
export function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/** Text search over names and full text. Drive has no separate search endpoint; this is `q`. */
export function driveSearchQuery(text: string): string {
  const escaped = escapeDriveQueryValue(text);
  return `(name contains '${escaped}' or fullText contains '${escaped}') and trashed = false`;
}

export function createGoogleDriveClient(
  config: GoogleDriveClientConfig,
): GoogleDriveClient | undefined {
  if (!config.clientId || !config.clientSecret || !config.refreshToken) return undefined;

  const accessToken = createGoogleAccessTokenProvider(config);

  async function request(path: string, init: RequestInit = {}): Promise<Response> {
    const token = await accessToken();
    const headers = new Headers(init.headers);
    headers.set('authorization', `Bearer ${token}`);
    const response = await fetchWithRetry(`${API_BASE}${path}`, { ...init, headers });
    if (!response.ok) {
      throw await driveError(response, path);
    }
    return response;
  }

  async function json<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await request(path, init);
    return response.json() as Promise<T>;
  }

  async function getFile(fileId: string): Promise<GoogleDriveFile> {
    const body = await json<RawFile>(
      `/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(FILE_FIELDS)}`,
    );
    return toFile(body);
  }

  return {
    async getAbout() {
      const body = await json<{
        user?: { displayName?: string; emailAddress?: string };
        storageQuota?: {
          limit?: string;
          usage?: string;
          usageInDrive?: string;
          usageInDriveTrash?: string;
        };
      }>(`/about?fields=${encodeURIComponent(ABOUT_FIELDS)}`);
      const quota = body.storageQuota ?? {};
      return {
        emailAddress: body.user?.emailAddress ?? null,
        displayName: body.user?.displayName ?? null,
        quota: {
          limit: quota.limit ? Number(quota.limit) : null,
          usage: quota.usage ? Number(quota.usage) : 0,
          usageInDrive: quota.usageInDrive ? Number(quota.usageInDrive) : 0,
          usageInDriveTrash: quota.usageInDriveTrash ? Number(quota.usageInDriveTrash) : 0,
        },
      };
    },

    async listFiles(params = {}) {
      const query = new URLSearchParams({ fields: `nextPageToken,files(${FILE_FIELDS})` });
      if (params.query) query.set('q', params.query);
      if (params.pageSize) query.set('pageSize', String(Math.min(Math.max(params.pageSize, 1), 1000)));
      if (params.pageToken) query.set('pageToken', params.pageToken);
      if (params.orderBy) query.set('orderBy', params.orderBy);
      const body = await json<{ files?: RawFile[]; nextPageToken?: string }>(`/files?${query}`);
      return {
        files: (body.files ?? []).map(toFile),
        ...(body.nextPageToken ? { nextPageToken: body.nextPageToken } : {}),
      };
    },

    async getFile(fileId) {
      return getFile(fileId);
    },

    async readFile(fileId) {
      const file = await getFile(fileId);
      const exportedAs = isNative(file.mimeType) ? NATIVE_EXPORTS[file.mimeType]! : null;

      if (exportedAs && !exportedAs.startsWith('text/') && exportedAs !== 'image/png') {
        return { file, text: null, exportedAs, truncated: false };
      }
      if (!exportedAs && file.size !== null && file.size > MAX_READ_CHARS * 4) {
        // Clearly binary and too large to be useful in a chat reply. The tool still returns the
        // metadata and link; it does not pull the bytes.
        return { file, text: null, exportedAs: null, truncated: false };
      }

      const response = exportedAs
        ? await request(`/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportedAs)}`)
        : await request(`/files/${encodeURIComponent(fileId)}?alt=media`);

      const contentType = exportedAs ?? response.headers.get('content-type') ?? file.mimeType;
      if (!contentType.startsWith('text/') && !contentType.includes('json') && !contentType.includes('xml')) {
        return { file, text: null, exportedAs, truncated: false };
      }

      const raw = await response.text();
      const truncated = raw.length > MAX_READ_CHARS;
      return {
        file,
        text: truncated ? raw.slice(0, MAX_READ_CHARS) : raw,
        exportedAs,
        truncated,
      };
    },

    async createFolder(name, parentId) {
      const body = await json<RawFile>(`/files?fields=${encodeURIComponent(FILE_FIELDS)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name,
          mimeType: 'application/vnd.google-apps.folder',
          ...(parentId ? { parents: [parentId] } : {}),
        }),
      });
      return toFile(body);
    },

    async uploadTextFile(input) {
      const metadata: Record<string, unknown> = {
        name: input.name,
        ...(input.parentId ? { parents: [input.parentId] } : {}),
      };
      let contentMime = input.mimeType;
      if (input.convertTo) {
        metadata.mimeType = `application/vnd.google-apps.${input.convertTo}`;
        contentMime = input.mimeType;
      } else {
        metadata.mimeType = input.mimeType;
      }

      const boundary = `dibbler-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      const body = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
            `${JSON.stringify(metadata)}\r\n--${boundary}\r\n` +
            `Content-Type: ${contentMime}\r\n\r\n`,
          'utf8',
        ),
        Buffer.from(input.content, 'utf8'),
        Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
      ]);

      const token = await accessToken();
      const response = await fetchWithRetry(
        `${UPLOAD_BASE}?uploadType=multipart&fields=${encodeURIComponent(FILE_FIELDS)}`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': `multipart/related; boundary=${boundary}`,
          },
          body,
        },
      );
      if (!response.ok) throw await driveError(response, 'files.create');
      return toFile((await response.json()) as RawFile);
    },

    async updateFile(fileId, changes) {
      const query = new URLSearchParams({ fields: FILE_FIELDS });
      if (changes.addParents) query.set('addParents', changes.addParents);
      if (changes.removeParents) query.set('removeParents', changes.removeParents);
      const body = await json<RawFile>(
        `/files/${encodeURIComponent(fileId)}?${query}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ...(changes.name !== undefined ? { name: changes.name } : {}),
            ...(changes.trashed !== undefined ? { trashed: changes.trashed } : {}),
          }),
        },
      );
      return toFile(body);
    },

    async deleteFile(fileId) {
      const response = await request(`/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
      // 204 is the success shape; request() already threw for anything else.
      void response;
    },

    async listPermissions(fileId) {
      const body = await json<{ permissions?: RawPermission[] }>(
        `/files/${encodeURIComponent(fileId)}/permissions?fields=permissions(id,type,role,emailAddress,displayName,domain,allowFileDiscovery)`,
      );
      return (body.permissions ?? []).map(toPermission);
    },

    async createPermission(fileId, input) {
      const query = new URLSearchParams({
        fields: 'id,type,role,emailAddress,displayName,domain,allowFileDiscovery',
        sendNotificationEmail: String(input.sendNotificationEmail ?? true),
      });
      const body = await json<RawPermission>(
        `/files/${encodeURIComponent(fileId)}/permissions?${query}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            type: input.type,
            role: input.role,
            ...(input.emailAddress ? { emailAddress: input.emailAddress } : {}),
            ...(input.domain ? { domain: input.domain } : {}),
          }),
        },
      );
      return toPermission(body);
    },

    async deletePermission(fileId, permissionId) {
      await request(
        `/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permissionId)}`,
        { method: 'DELETE' },
      );
    },
  };
}

interface RawFile {
  id: string;
  name?: string;
  mimeType?: string;
  size?: string;
  createdTime?: string;
  modifiedTime?: string;
  webViewLink?: string;
  iconLink?: string;
  parents?: string[];
  trashed?: boolean;
  owners?: Array<{ displayName?: string; emailAddress?: string }>;
  capabilities?: { canEdit?: boolean; canShare?: boolean; canDelete?: boolean };
}

function toFile(raw: RawFile): GoogleDriveFile {
  return {
    id: raw.id,
    name: raw.name ?? '(untitled)',
    mimeType: raw.mimeType ?? 'application/octet-stream',
    size: raw.size ? Number(raw.size) : null,
    createdTime: raw.createdTime ?? null,
    modifiedTime: raw.modifiedTime ?? null,
    webViewLink: raw.webViewLink ?? null,
    iconLink: raw.iconLink ?? null,
    parents: raw.parents ?? [],
    trashed: raw.trashed === true,
    owners: (raw.owners ?? []).map((owner) => ({
      displayName: owner.displayName ?? null,
      emailAddress: owner.emailAddress ?? null,
    })),
    capabilities: {
      canEdit: raw.capabilities?.canEdit === true,
      canShare: raw.capabilities?.canShare === true,
      canDelete: raw.capabilities?.canDelete === true,
    },
  };
}

interface RawPermission {
  id: string;
  type: GoogleDrivePermission['type'];
  role: GoogleDrivePermission['role'];
  emailAddress?: string;
  displayName?: string;
  domain?: string;
  allowFileDiscovery?: boolean;
}

function toPermission(raw: RawPermission): GoogleDrivePermission {
  return {
    id: raw.id,
    type: raw.type,
    role: raw.role,
    emailAddress: raw.emailAddress ?? null,
    displayName: raw.displayName ?? null,
    domain: raw.domain ?? null,
    allowFileDiscovery: raw.allowFileDiscovery ?? null,
  };
}

/** Google returns `{ error: { message, code } }`; surfacing just that message is what makes a
 *  permission or quota failure readable in a tool result instead of a bare "400". */
async function driveError(response: Response, where: string): Promise<Error> {
  let detail = response.statusText;
  try {
    const body = (await response.json()) as { error?: { message?: string } };
    if (body.error?.message) detail = body.error.message;
  } catch {
    // Not JSON; the status text is the best available.
  }
  if (response.status === 401) {
    return new Error(
      `Google Drive rejected the grant (401) — reconnect Google Drive from Settings. (${detail})`,
    );
  }
  return new Error(`Google Drive ${where} failed ${response.status}: ${detail}`);
}

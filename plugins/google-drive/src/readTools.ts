/**
 * @file plugins/google-drive/src/readTools.ts
 * @stamp 2026-11-22
 * @architectural-role IO Wrapper — the read half of the Google Drive tool surface
 * @description
 * Six read-only tools, deliberately separate from the mutating half so the write gate lives on
 * exactly one side of the package: get storage (quota plus the largest files), list a folder,
 * search by name/content, read metadata, read/export content, and list who a file is shared with.
 *
 * None of these touches a Drive write. They still need the caller's own client, resolved through
 * `deps.userIntegrations.googleDrive(ctx.userId)`, so one member's drive is never reachable from
 * another member's chat. The returned file shape is the client's own projection, not Google's raw
 * payload — a stable shape the model can reason about.
 *
 * @api-declaration
 * createReadTools(driveForUser) — get_drive_storage, list_drive_files, search_drive_files,
 *   get_drive_file, read_drive_file, list_drive_permissions
 *
 * @contract
 *   assertions:
 *     purity:          impure (network calls through the resolved client)
 *     state_ownership: []
 *     external_io:     [Google Drive API]
 */

import { driveSearchQuery, type GoogleDriveFile } from '@dibbler/orchestrator/google-drive';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { driveClientFor, type DriveForUser } from './clientForContext.js';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function fileSummary(file: GoogleDriveFile) {
  return {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    sizeBytes: file.size,
    modifiedTime: file.modifiedTime,
    webViewLink: file.webViewLink,
    parents: file.parents,
    trashed: file.trashed,
  };
}

function createGetStorageTool(driveForUser: DriveForUser): RegisteredTool {
  return {
    definition: {
      name: 'drive_get_storage',
      description:
        'Report Google Drive storage for the connected account: total used, the plan limit, bytes in Drive, bytes in trash, and the largest files. Use this for "how much Drive space do I have / what is using it".',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
    handler: async (_args, ctx) => {
      const client = await driveClientFor(ctx, driveForUser);
      const about = await client.getAbout();

      // The largest-files list is a convenience, not the quota answer; a failure here must not
      // turn a successful storage report into an error.
      let largest: Array<ReturnType<typeof fileSummary>> = [];
      let largestError: string | undefined;
      try {
        const result = await client.listFiles({
          query: 'trashed = false',
          orderBy: 'quotaBytesUsed desc',
          pageSize: 10,
        });
        largest = result.files.map(fileSummary);
      } catch (err) {
        largestError = err instanceof Error ? err.message : String(err);
      }

      const { quota } = about;
      return {
        account: { emailAddress: about.emailAddress, displayName: about.displayName },
        quota,
        usedPercent: quota.limit ? Math.round((quota.usage / quota.limit) * 1000) / 10 : null,
        largestFiles: largest,
        ...(largestError ? { largestFilesError: largestError } : {}),
      };
    },
  };
}

interface ListArgs {
  folderId?: string;
  limit?: number;
  pageToken?: string;
  orderBy?: string;
}

function isListArgs(value: unknown): value is ListArgs {
  if (!isObject(value)) return false;
  const v = value;
  if (v.folderId !== undefined && typeof v.folderId !== 'string') return false;
  if (v.limit !== undefined && typeof v.limit !== 'number') return false;
  if (v.pageToken !== undefined && typeof v.pageToken !== 'string') return false;
  if (v.orderBy !== undefined && typeof v.orderBy !== 'string') return false;
  return true;
}

function createListFilesTool(driveForUser: DriveForUser): RegisteredTool {
  return {
    definition: {
      name: 'drive_list_files',
      description:
        'List files and folders in Google Drive. With folderId, lists that folder\'s direct children; without it, lists files at the top of My Drive. Use drive_search_files to search by text.',
      parameters: {
        type: 'object',
        properties: {
          folderId: { type: 'string', description: 'Folder id to list. Use "root" for My Drive.' },
          limit: { type: 'number', description: 'Maximum results (1-100). Defaults to 25.' },
          pageToken: { type: 'string', description: 'nextPageToken from a previous call.' },
          orderBy: {
            type: 'string',
            description: 'Drive sort, e.g. "modifiedTime desc", "name", "quotaBytesUsed desc". Defaults to modifiedTime desc.',
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isListArgs(args)) {
        throw new Error('drive_list_files accepts optional folderId, limit, pageToken and orderBy');
      }
      const client = await driveClientFor(ctx, driveForUser);
      const parent = args.folderId?.trim() || 'root';
      const escapedParent = parent.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const result = await client.listFiles({
        query: `'${escapedParent}' in parents and trashed = false`,
        pageSize: Math.min(Math.max(args.limit ?? 25, 1), 100),
        orderBy: args.orderBy ?? 'modifiedTime desc',
        ...(args.pageToken ? { pageToken: args.pageToken } : {}),
      });
      return {
        folderId: parent,
        files: result.files.map(fileSummary),
        ...(result.nextPageToken ? { nextPageToken: result.nextPageToken } : {}),
      };
    },
  };
}

interface SearchArgs {
  text: string;
  limit?: number;
}

function isSearchArgs(value: unknown): value is SearchArgs {
  if (!isObject(value)) return false;
  return typeof value.text === 'string' && (value.limit === undefined || typeof value.limit === 'number');
}

function createSearchFilesTool(driveForUser: DriveForUser): RegisteredTool {
  return {
    definition: {
      name: 'drive_search_files',
      description:
        'Search Google Drive by file name and file contents. Returns matching files, newest first.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Text to find in names or contents.' },
          limit: { type: 'number', description: 'Maximum results (1-100). Defaults to 25.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isSearchArgs(args)) {
        throw new Error('drive_search_files requires text (string) and accepts an optional limit');
      }
      const text = args.text.trim();
      if (!text) throw new Error('drive_search_files requires non-empty text');
      const client = await driveClientFor(ctx, driveForUser);
      const result = await client.listFiles({
        query: driveSearchQuery(text),
        pageSize: Math.min(Math.max(args.limit ?? 25, 1), 100),
        orderBy: 'modifiedTime desc',
      });
      return { query: text, files: result.files.map(fileSummary) };
    },
  };
}

interface FileIdArgs {
  fileId: string;
}

function isFileIdArgs(value: unknown): value is FileIdArgs {
  return isObject(value) && typeof value.fileId === 'string' && value.fileId.trim().length > 0;
}

function createGetFileTool(driveForUser: DriveForUser): RegisteredTool {
  return {
    definition: {
      name: 'drive_get_file',
      description:
        'Read one Drive file\'s metadata: name, type, size, owners, parents, modified time, link, and whether the connected account may edit or share it.',
      parameters: {
        type: 'object',
        properties: { fileId: { type: 'string', description: 'The Drive file id.' } },
        required: ['fileId'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isFileIdArgs(args)) throw new Error('drive_get_file requires a fileId');
      const client = await driveClientFor(ctx, driveForUser);
      return { file: await client.getFile(args.fileId.trim()) };
    },
  };
}

function createReadFileTool(driveForUser: DriveForUser): RegisteredTool {
  return {
    definition: {
      name: 'drive_read_file',
      description:
        'Read a Drive file\'s text content. Google Docs, Sheets and Slides are exported to text/CSV/plain. Binary files return metadata and a link instead of bytes. Long text is truncated.',
      parameters: {
        type: 'object',
        properties: { fileId: { type: 'string', description: 'The Drive file id.' } },
        required: ['fileId'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isFileIdArgs(args)) throw new Error('drive_read_file requires a fileId');
      const client = await driveClientFor(ctx, driveForUser);
      const result = await client.readFile(args.fileId.trim());
      return {
        file: fileSummary(result.file),
        text: result.text,
        exportedAs: result.exportedAs,
        truncated: result.truncated,
        ...(result.text === null
          ? { note: 'This file has no textual content available via the API; use the webViewLink to open it.' }
          : {}),
      };
    },
  };
}

function createListPermissionsTool(driveForUser: DriveForUser): RegisteredTool {
  return {
    definition: {
      name: 'drive_list_permissions',
      description: 'List who a Drive file or folder is shared with, and at what role.',
      parameters: {
        type: 'object',
        properties: { fileId: { type: 'string', description: 'The Drive file id.' } },
        required: ['fileId'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isFileIdArgs(args)) throw new Error('drive_list_permissions requires a fileId');
      const client = await driveClientFor(ctx, driveForUser);
      return { fileId: args.fileId.trim(), permissions: await client.listPermissions(args.fileId.trim()) };
    },
  };
}

export function createReadTools(driveForUser: DriveForUser): RegisteredTool[] {
  return [
    createGetStorageTool(driveForUser),
    createListFilesTool(driveForUser),
    createSearchFilesTool(driveForUser),
    createGetFileTool(driveForUser),
    createReadFileTool(driveForUser),
    createListPermissionsTool(driveForUser),
  ];
}

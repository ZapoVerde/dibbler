/**
 * @file plugins/google-drive/src/writeTools.ts
 * @stamp 2026-11-22
 * @architectural-role IO Wrapper — the mutating half of the Google Drive tool surface
 * @description
 * Eight tools that change something: create a folder, upload text as a file, rename, move, trash,
 * permanently delete, share, and revoke a share. Every one resolves the client through
 * `driveWriteClientFor`, which refuses before any network call unless the member has turned on
 * "Allow changes" for their own account. That is the same two-gate shape as the GitHub package:
 * being offered a tool is not the same thing as being allowed to use it.
 *
 * Permanent delete is the one irreversible action, so it requires `confirm: true` in the arguments
 * as well as the write switch. Trash is the normal removal path and stays one call; permanent
 * delete is deliberately harder to reach by accident.
 *
 * @api-declaration
 * createWriteTools(driveForUser) — create_drive_folder, upload_drive_file, rename_drive_file,
 *   move_drive_file, trash_drive_file, delete_drive_file, share_drive_file, remove_drive_permission
 *
 * @contract
 *   assertions:
 *     purity:          impure (network calls through the resolved client)
 *     state_ownership: []
 *     external_io:     [Google Drive API]
 */

import type { GoogleDriveFile, GoogleDrivePermission } from '@dibbler/orchestrator/google-drive';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { driveWriteClientFor, type DriveForUser } from './clientForContext.js';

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

interface CreateFolderArgs {
  name: string;
  parentId?: string;
}

function isCreateFolderArgs(value: unknown): value is CreateFolderArgs {
  if (!isObject(value)) return false;
  return (
    typeof value.name === 'string' &&
    value.name.trim().length > 0 &&
    (value.parentId === undefined || typeof value.parentId === 'string')
  );
}

function createCreateFolderTool(driveForUser: DriveForUser): RegisteredTool {
  return {
    definition: {
      name: 'drive_create_folder',
      description: 'Create a folder in Google Drive, optionally inside another folder.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Folder name.' },
          parentId: { type: 'string', description: 'Parent folder id. Omit for My Drive root.' },
        },
        required: ['name'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isCreateFolderArgs(args)) throw new Error('drive_create_folder requires a non-empty name');
      const client = await driveWriteClientFor(ctx, driveForUser);
      const folder = await client.createFolder(args.name.trim(), args.parentId?.trim());
      return { folder: fileSummary(folder) };
    },
  };
}

interface UploadArgs {
  name: string;
  content: string;
  mimeType?: string;
  parentId?: string;
  convertTo?: 'document' | 'spreadsheet' | 'presentation';
}

function isUploadArgs(value: unknown): value is UploadArgs {
  if (!isObject(value)) return false;
  if (typeof value.name !== 'string' || value.name.trim().length === 0) return false;
  if (typeof value.content !== 'string') return false;
  if (value.mimeType !== undefined && typeof value.mimeType !== 'string') return false;
  if (value.parentId !== undefined && typeof value.parentId !== 'string') return false;
  if (
    value.convertTo !== undefined &&
    value.convertTo !== 'document' &&
    value.convertTo !== 'spreadsheet' &&
    value.convertTo !== 'presentation'
  ) {
    return false;
  }
  return true;
}

function createUploadFileTool(driveForUser: DriveForUser): RegisteredTool {
  return {
    definition: {
      name: 'drive_upload_file',
      description:
        'Upload UTF-8 text as a new Google Drive file. Optionally import it as a Google Doc, Sheet or Slides deck. Binary uploads are not supported; this is for text, Markdown, CSV and similar.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'File name, including extension.' },
          content: { type: 'string', description: 'The UTF-8 text to store.' },
          mimeType: { type: 'string', description: 'Source MIME type. Defaults to text/plain.' },
          parentId: { type: 'string', description: 'Parent folder id. Omit for My Drive root.' },
          convertTo: {
            type: 'string',
            enum: ['document', 'spreadsheet', 'presentation'],
            description: 'Import as a Google-native file instead of storing the text as-is.',
          },
        },
        required: ['name', 'content'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isUploadArgs(args)) {
        throw new Error('drive_upload_file requires name and content, with optional mimeType, parentId and convertTo');
      }
      const client = await driveWriteClientFor(ctx, driveForUser);
      const file = await client.uploadTextFile({
        name: args.name.trim(),
        content: args.content,
        mimeType: args.mimeType ?? 'text/plain',
        ...(args.parentId ? { parentId: args.parentId.trim() } : {}),
        ...(args.convertTo ? { convertTo: args.convertTo } : {}),
      });
      return { file: fileSummary(file) };
    },
  };
}

interface RenameArgs {
  fileId: string;
  name: string;
}

function isRenameArgs(value: unknown): value is RenameArgs {
  return (
    isObject(value) &&
    typeof value.fileId === 'string' &&
    value.fileId.trim().length > 0 &&
    typeof value.name === 'string' &&
    value.name.trim().length > 0
  );
}

function createRenameFileTool(driveForUser: DriveForUser): RegisteredTool {
  return {
    definition: {
      name: 'drive_rename_file',
      description: 'Rename a Google Drive file or folder. The id does not change.',
      parameters: {
        type: 'object',
        properties: {
          fileId: { type: 'string', description: 'The Drive file or folder id.' },
          name: { type: 'string', description: 'New name.' },
        },
        required: ['fileId', 'name'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isRenameArgs(args)) throw new Error('drive_rename_file requires fileId and a non-empty name');
      const client = await driveWriteClientFor(ctx, driveForUser);
      const file = await client.updateFile(args.fileId.trim(), { name: args.name.trim() });
      return { file: fileSummary(file) };
    },
  };
}

interface MoveArgs {
  fileId: string;
  folderId: string;
}

function isMoveArgs(value: unknown): value is MoveArgs {
  return (
    isObject(value) &&
    typeof value.fileId === 'string' &&
    value.fileId.trim().length > 0 &&
    typeof value.folderId === 'string' &&
    value.folderId.trim().length > 0
  );
}

function createMoveFileTool(driveForUser: DriveForUser): RegisteredTool {
  return {
    definition: {
      name: 'drive_move_file',
      description: 'Move a Google Drive file or folder into another folder.',
      parameters: {
        type: 'object',
        properties: {
          fileId: { type: 'string', description: 'The file or folder to move.' },
          folderId: { type: 'string', description: 'Destination folder id.' },
        },
        required: ['fileId', 'folderId'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isMoveArgs(args)) throw new Error('drive_move_file requires fileId and folderId');
      const client = await driveWriteClientFor(ctx, driveForUser);
      const fileId = args.fileId.trim();
      const current = await client.getFile(fileId);
      const file = await client.updateFile(fileId, {
        addParents: args.folderId.trim(),
        ...(current.parents.length > 0 ? { removeParents: current.parents.join(',') } : {}),
      });
      return { file: fileSummary(file) };
    },
  };
}

function createTrashFileTool(driveForUser: DriveForUser): RegisteredTool {
  return {
    definition: {
      name: 'drive_trash_file',
      description:
        'Move a Google Drive file or folder to the trash. Recoverable from Drive for 30 days; use drive_delete_file only when permanent deletion is explicitly intended.',
      parameters: {
        type: 'object',
        properties: { fileId: { type: 'string', description: 'The file or folder id.' } },
        required: ['fileId'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isObject(args) || typeof args.fileId !== 'string' || !args.fileId.trim()) {
        throw new Error('drive_trash_file requires a fileId');
      }
      const client = await driveWriteClientFor(ctx, driveForUser);
      const file = await client.updateFile(args.fileId.trim(), { trashed: true });
      return { file: fileSummary(file), trashed: true };
    },
  };
}

function createDeleteFileTool(driveForUser: DriveForUser): RegisteredTool {
  return {
    definition: {
      name: 'drive_delete_file',
      description:
        'Permanently delete a Google Drive file or folder, bypassing the trash. Irreversible. Requires confirm: true. Prefer drive_trash_file unless the user asked for permanent deletion.',
      parameters: {
        type: 'object',
        properties: {
          fileId: { type: 'string', description: 'The file or folder id.' },
          confirm: { type: 'boolean', description: 'Must be true; confirms the deletion is permanent.' },
        },
        required: ['fileId', 'confirm'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isObject(args) || typeof args.fileId !== 'string' || !args.fileId.trim()) {
        throw new Error('drive_delete_file requires a fileId');
      }
      if (args.confirm !== true) {
        throw new Error(
          'drive_delete_file permanently deletes and requires confirm: true. Use drive_trash_file to move it to the trash instead.',
        );
      }
      const client = await driveWriteClientFor(ctx, driveForUser);
      await client.deleteFile(args.fileId.trim());
      return { fileId: args.fileId.trim(), deleted: true, permanent: true };
    },
  };
}

interface ShareArgs {
  fileId: string;
  role: 'reader' | 'commenter' | 'writer';
  email?: string;
  domain?: string;
  notify?: boolean;
}

function isShareArgs(value: unknown): value is ShareArgs {
  if (!isObject(value)) return false;
  if (typeof value.fileId !== 'string' || !value.fileId.trim()) return false;
  if (value.role !== 'reader' && value.role !== 'commenter' && value.role !== 'writer') return false;
  if (value.email !== undefined && typeof value.email !== 'string') return false;
  if (value.domain !== undefined && typeof value.domain !== 'string') return false;
  if (value.notify !== undefined && typeof value.notify !== 'boolean') return false;
  return true;
}

function createShareFileTool(driveForUser: DriveForUser): RegisteredTool {
  return {
    definition: {
      name: 'drive_share_file',
      description:
        'Share a Drive file or folder. Give an email to share with one person, a domain to share with a Google Workspace domain, or neither to make it anyone-with-the-link. The role decides read, comment or write access.',
      parameters: {
        type: 'object',
        properties: {
          fileId: { type: 'string', description: 'The file or folder id.' },
          role: { type: 'string', enum: ['reader', 'commenter', 'writer'], description: 'Access level.' },
          email: { type: 'string', description: 'Person to share with. Omit for link/domain sharing.' },
          domain: { type: 'string', description: 'Workspace domain to share with.' },
          notify: { type: 'boolean', description: 'Send Google\'s notification email. Defaults to true.' },
        },
        required: ['fileId', 'role'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isShareArgs(args)) throw new Error('drive_share_file requires fileId and a role of reader, commenter or writer');
      const client = await driveWriteClientFor(ctx, driveForUser);
      const type = args.email ? 'user' : args.domain ? 'domain' : 'anyone';
      const permission: GoogleDrivePermission = await client.createPermission(args.fileId.trim(), {
        type,
        role: args.role,
        ...(args.email ? { emailAddress: args.email.trim() } : {}),
        ...(args.domain ? { domain: args.domain.trim() } : {}),
        sendNotificationEmail: args.notify ?? true,
      });
      return { fileId: args.fileId.trim(), permission };
    },
  };
}

function createRemovePermissionTool(driveForUser: DriveForUser): RegisteredTool {
  return {
    definition: {
      name: 'drive_remove_permission',
      description:
        'Revoke one sharing permission from a Drive file or folder. Use drive_list_permissions first to find the permission id.',
      parameters: {
        type: 'object',
        properties: {
          fileId: { type: 'string', description: 'The file or folder id.' },
          permissionId: { type: 'string', description: 'The permission id from drive_list_permissions.' },
        },
        required: ['fileId', 'permissionId'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (
        !isObject(args) ||
        typeof args.fileId !== 'string' ||
        !args.fileId.trim() ||
        typeof args.permissionId !== 'string' ||
        !args.permissionId.trim()
      ) {
        throw new Error('drive_remove_permission requires fileId and permissionId');
      }
      const client = await driveWriteClientFor(ctx, driveForUser);
      await client.deletePermission(args.fileId.trim(), args.permissionId.trim());
      return { fileId: args.fileId.trim(), permissionId: args.permissionId.trim(), removed: true };
    },
  };
}

export function createWriteTools(driveForUser: DriveForUser): RegisteredTool[] {
  return [
    createCreateFolderTool(driveForUser),
    createUploadFileTool(driveForUser),
    createRenameFileTool(driveForUser),
    createMoveFileTool(driveForUser),
    createTrashFileTool(driveForUser),
    createDeleteFileTool(driveForUser),
    createShareFileTool(driveForUser),
    createRemovePermissionTool(driveForUser),
  ];
}

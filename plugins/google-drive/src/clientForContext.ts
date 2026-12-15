/**
 * @file plugins/google-drive/src/clientForContext.ts
 * @stamp 2026-11-22
 * @architectural-role IO Wrapper — resolves the caller's Drive client and write switch
 * @description
 * Every Drive tool needs the same two steps before it can act: resolve the caller's own Drive
 * client, and (for a mutating tool) check the caller's own opt-in first. Keeping them here means
 * the 14 tools cannot drift on the "not connected" message or on which gate protects a write.
 *
 * The write switch is a per-member row in `user_integration_settings`, read through the caller's
 * already-scoped session. Resolution is ordered connection-first: a member who has not connected
 * Drive is told to connect, and only a connected member who has not opted in is told to turn the
 * switch on. Checking the switch first sent unconnected accounts to a toggle that could not help.
 *
 * @api-declaration
 * NOT_CONNECTED_MESSAGE, WRITE_DISABLED_MESSAGE — the actionable refusals
 * DriveForUser — (userId) => Promise<GoogleDriveClient | undefined>
 * driveClientFor(ctx, driveForUser) — read tools; throws NOT_CONNECTED_MESSAGE when unset
 * driveWriteClientFor(ctx, driveForUser) — write tools; resolves the connection first, then
 *   enforces the write switch
 * readDriveWriteEnabled(db) — true only for the literal stored value 'true'
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres read through ctx.db)
 *     state_ownership: []
 *     external_io:     [Postgres, via the DbSession it is given]
 */

import type { GoogleDriveClient } from '@dibbler/orchestrator/google-drive';
import type { DbSession } from '@dibbler/orchestrator/postgres';
import type { ToolHandlerContext } from '@dibbler/orchestrator/tool-registry';

export type DriveForUser = (userId: string) => Promise<GoogleDriveClient | undefined>;

export const NOT_CONNECTED_MESSAGE =
  'Google Drive is not connected for this account. Open the Extensions tab → Google Drive, ' +
  'choose "Connect Google Drive", and approve the consent screen.';

export const WRITE_DISABLED_MESSAGE =
  'Google Drive changes are disabled for this account. Open the Extensions tab → Google Drive ' +
  'and turn on "Allow changes", then ask again.';

export async function readDriveWriteEnabled(db: DbSession): Promise<boolean> {
  const rows = await db.query<{ value: string }>(
    "select value from user_integration_settings where key = 'google_drive_write_enabled'",
  );
  return rows[0]?.value === 'true';
}

export async function driveClientFor(
  ctx: ToolHandlerContext,
  driveForUser: DriveForUser,
): Promise<GoogleDriveClient> {
  const client = await driveForUser(ctx.userId);
  if (!client) throw new Error(NOT_CONNECTED_MESSAGE);
  return client;
}

export async function driveWriteClientFor(
  ctx: ToolHandlerContext,
  driveForUser: DriveForUser,
): Promise<GoogleDriveClient> {
  // Connection first, then the write switch. Reversing these told an account that had never
  // connected to "turn on Allow changes", which is the wrong next step and sends the person to a
  // toggle that cannot fix anything. The resolver is cheap (a cached lookup, no network).
  const client = await driveClientFor(ctx, driveForUser);
  if (!(await readDriveWriteEnabled(ctx.db))) throw new Error(WRITE_DISABLED_MESSAGE);
  return client;
}

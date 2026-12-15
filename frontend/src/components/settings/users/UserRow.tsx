/**
 * @file frontend/src/components/settings/users/UserRow.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — one workspace member row and its three actions
 * @description
 * The `<tr>` of the Members table, split out of UsersPanel.tsx along the row seam. It draws the
 * member's name, sign-in address and its Cloudflare state, the two visibility cells, and the three
 * buttons. Every button calls a handler passed in by the panel; the busy flag comes from the panel
 * too. It performs no IO and holds no state.
 *
 * @api-declaration
 *   UserRow — props: user, openUntilConfigured, busyUserId, patch, revokeAccess. Renders one row.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { UserSummary } from '../../../api/types';
import { Button } from '../../../ui';
import {
  adminToggleLabel,
  adminToggleNote,
  memberAccessSyncLabel,
  memberAdminLabel,
  memberPrivateSectionsLabel,
  privateSectionsToggleLabel,
  privateSectionsToggleNote,
} from './usersFormat';

interface UserRowProps {
  user: UserSummary;
  openUntilConfigured: boolean;
  busyUserId: string | null;
  patch: (
    user: UserSummary,
    body: { isAdmin?: boolean; privateSections?: boolean; name?: string; email?: string | null },
    note: string,
  ) => void;
  revokeAccess: (user: UserSummary) => void;
}

export function UserRow({
  user,
  openUntilConfigured,
  busyUserId,
  patch,
  revokeAccess,
}: UserRowProps) {
  return (
    <tr>
      <td>{user.name}</td>
      <td className={user.email ? '' : 'badge-no'}>
        {user.email ?? 'none — API key only'}
        {user.email && (
          <div className="status">
            {memberAccessSyncLabel(user)}
          </div>
        )}
      </td>
      <td className={user.isAdmin ? 'badge-yes' : 'badge-no'}>
        {memberAdminLabel(user, openUntilConfigured)}
      </td>
      <td className={user.privateSections ? 'badge-yes' : 'badge-no'}>
        {memberPrivateSectionsLabel(user)}
      </td>
      <td>
        <Button
          type="button"
          disabled={busyUserId !== null}
          onClick={() =>
            patch(
              user,
              { isAdmin: !user.isAdmin },
              adminToggleNote(user, openUntilConfigured),
            )
          }
        >
          {adminToggleLabel(user)}
        </Button>{' '}
        <Button
          type="button"
          disabled={busyUserId !== null}
          onClick={() =>
            patch(
              user,
              { privateSections: !user.privateSections },
              privateSectionsToggleNote(user),
            )
          }
        >
          {privateSectionsToggleLabel(user)}
        </Button>{' '}
        <Button
          type="button"
          disabled={busyUserId !== null || !user.email}
          onClick={() => revokeAccess(user)}
        >
          {busyUserId === user.userId ? 'Saving…' : 'Revoke access'}
        </Button>
      </td>
    </tr>
  );
}

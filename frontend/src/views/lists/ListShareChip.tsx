/**
 * @file frontend/src/views/lists/ListShareChip.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the list heading's share/private chip
 * @description
 * Draws the chip beside a list's heading: an owner sees a clickable Shared/Private chip that opens
 * the share modal, and a viewer sees a static "Shared by …" chip. It holds no state — the modal's
 * open/closed life stays in ListsView, which receives the click through setSharingList.
 *
 * @api-declaration
 * ListShareChip — props are the list, ownership/sharing flags, and the setter the chip calls.
 * @contract
 *   assertions:
 *     purity:          pure (props in, JSX out)
 *     state_ownership: []
 *     external_io:     []
 */

import type { ListSummary } from '../../api/types';
import { Chip } from '../../ui';

interface ListShareChipProps {
  selectedList: ListSummary;
  isOwner: boolean;
  isShared: boolean;
  setSharingList: (list: ListSummary | null) => void;
}

export default function ListShareChip({ selectedList, isOwner, isShared, setSharingList }: ListShareChipProps) {
  return isOwner ? (
    <Chip
      className="list-share-chip"
      selected={isShared}
      title="Choose who can see and use this list"
      onClick={() => setSharingList(selectedList)}
    >
      {isShared ? `Shared · ${selectedList.sharedWith.length}` : 'Private'}
    </Chip>
  ) : (
    <Chip static selected className="list-share-chip" title={`Owned by ${selectedList.ownerName}`}>
      Shared by {selectedList.ownerName}
    </Chip>
  );
}

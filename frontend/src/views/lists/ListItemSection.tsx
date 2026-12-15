/**
 * @file frontend/src/views/lists/ListItemSection.tsx
 * @stamp 2026-11-16
 * @architectural-role Pure Presentation — a list's heading and its grouped item sections
 * @description
 * Draws the selected list's heading (with its share chip) and one GroupList per section, delegating
 * each item to ListItemRow. It receives the already-bucketed items and every callback from
 * ListsView, so it holds no state and performs no IO — the grouping itself lives in listsFormat.ts.
 *
 * @api-declaration
 * ListItemSection — props are the selected list, viewer/list flags, the bucketed items, and the
 * item callbacks; setSharingList opens the owner's share modal.
 * @contract
 *   assertions:
 *     purity:          pure (props in, JSX out)
 *     state_ownership: []
 *     external_io:     []
 */

import type { ListItem, ListSummary } from '../../api/types';
import { GroupHeading, GroupList, SectionLabel } from '../../ui';
import ListItemRow from './ListItemRow';
import ListShareChip from './ListShareChip';

interface ListItemSectionProps {
  selectedList: ListSummary | undefined;
  isOwner: boolean;
  isShared: boolean;
  bySection: Map<string, ListItem[]>;
  showPriority: boolean;
  showDueDates: boolean;
  currentUserId: string | null;
  setSharingList: (list: ListSummary | null) => void;
  completeItem: (item: ListItem) => void;
  removeItem: (item: ListItem) => void;
  updateItem: (item: ListItem, patch: { priority?: string; due_at?: string }) => void;
  addToCalendar: (item: ListItem) => void;
}

export default function ListItemSection({
  selectedList,
  isOwner,
  isShared,
  bySection,
  showPriority,
  showDueDates,
  currentUserId,
  setSharingList,
  completeItem,
  removeItem,
  updateItem,
  addToCalendar,
}: ListItemSectionProps) {
  return (
    <section className="list-group">
      <div className="list-heading-row">
        <GroupHeading>{selectedList?.name ?? '…'}</GroupHeading>
        {selectedList && (
          <ListShareChip
            selectedList={selectedList}
            isOwner={isOwner}
            isShared={isShared}
            setSharingList={setSharingList}
          />
        )}
      </div>
      {[...bySection.entries()].map(([section, sectionItems]) => (
        <div key={section} className="list-section">
          {section && <SectionLabel as="h3">{section}</SectionLabel>}
          <GroupList>
            {sectionItems.map((item) => (
              <ListItemRow
                key={item.itemId}
                item={item}
                isShared={isShared}
                currentUserId={currentUserId}
                isOwner={isOwner}
                showPriority={showPriority}
                showDueDates={showDueDates}
                completeItem={completeItem}
                removeItem={removeItem}
                updateItem={updateItem}
                addToCalendar={addToCalendar}
              />
            ))}
          </GroupList>
        </div>
      ))}
    </section>
  );
}

/**
 * @file frontend/src/views/lists/AddListFields.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the new-list name input and its known-name datalist
 * @description
 * Draws the list-name field shown when no list is picked yet, plus the datalist of existing names
 * the field suggests. It holds no draft: the name and its setter come from ListsView, which keeps
 * the add-item draft that submit uses.
 *
 * @api-declaration
 * AddListFields — props are the draft name, its setter, and the known list names to suggest.
 * @contract
 *   assertions:
 *     purity:          pure (props in, JSX out)
 *     state_ownership: []
 *     external_io:     []
 */

import { Input } from '../../ui';

interface AddListFieldsProps {
  newListName: string;
  setNewListName: (name: string) => void;
  knownListNames: string[];
}

export default function AddListFields({ newListName, setNewListName, knownListNames }: AddListFieldsProps) {
  return (
    <>
      <Input
        list="known-lists"
        value={newListName}
        onChange={(e) => setNewListName(e.target.value)}
        placeholder="List name"
      />
      <datalist id="known-lists">
        {knownListNames.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </>
  );
}

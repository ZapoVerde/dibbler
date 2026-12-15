/**
 * @file frontend/src/components/promptStacks/PromptStackListPane.tsx
 * @stamp 2026-10-24
 * @architectural-role Pure Presentation — the prompt-stack library list
 * @description
 * Left pane of the Prompt Stacks tab. It renders whatever rows the view loaded and reports a
 * selection; it owns no state and performs no IO.
 *
 * @api-declaration PromptStackListPane — list of presets with built-in/default badges.
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { PromptStack } from '../../api/types';
import { Button } from '../../ui';

interface PromptStackListPaneProps {
  stacks: PromptStack[];
  selectedId: string | null;
  busy: boolean;
  onSelect: (id: string) => void;
  onCreate: () => void;
}

export function PromptStackListPane({ stacks, selectedId, busy, onSelect, onCreate }: PromptStackListPaneProps) {
  return (
    <aside className="promptstacks-list">
      <div className="promptstacks-list-head">
        <h2>Prompt Stacks</h2>
        <Button size="sm" variant="create" onClick={onCreate} disabled={busy}>
          + New
        </Button>
      </div>
      <div className="promptstacks-rows">
        {stacks.length === 0 && <div className="empty-state small">No prompt stacks yet.</div>}
        {stacks.map((stack) => (
          <button
            type="button"
            key={stack.stackId}
            className={`promptstacks-row${stack.stackId === selectedId ? ' selected' : ''}`}
            onClick={() => onSelect(stack.stackId)}
          >
            <span className="promptstacks-row-name">{stack.name}</span>
            <span className="promptstacks-row-meta">
              {stack.isBuiltin && <span className="promptstacks-chip">built-in</span>}
              {stack.isDefault && <span className="promptstacks-chip default">default</span>}
            </span>
          </button>
        ))}
      </div>
    </aside>
  );
}

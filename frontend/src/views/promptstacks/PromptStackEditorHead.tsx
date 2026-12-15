/**
 * @file frontend/src/views/promptstacks/PromptStackEditorHead.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — the selected stack's name and action buttons
 * @description
 * The header of the Prompt Stacks editor: the editable name field and the save/discard/delete,
 * clone, copy-analysis and default-toggle actions. It renders props only and reports each click
 * upward; the view owns the draft, the save lock and the library mutations. It deliberately does
 * not decide when an action is enabled — that remains the view's save-lock and dirty state.
 *
 * @api-declaration PromptStackEditorHead — name input plus save, discard, delete, clone, copy and
 *   default actions; every handler is supplied by the view.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { Button } from '../../ui';

interface PromptStackEditorHeadProps {
  draftName: string;
  readOnly: boolean;
  busy: boolean;
  dirty: boolean;
  saved: boolean;
  copied: boolean;
  isDefault: boolean;
  onNameChange: (name: string) => void;
  onSave: () => void;
  onDiscard: () => void;
  onDelete: () => void;
  onClone: () => void;
  onCopyAnalysis: () => void;
  onSetDefault: () => void;
}

export function PromptStackEditorHead({
  draftName,
  readOnly,
  busy,
  dirty,
  saved,
  copied,
  isDefault,
  onNameChange,
  onSave,
  onDiscard,
  onDelete,
  onClone,
  onCopyAnalysis,
  onSetDefault,
}: PromptStackEditorHeadProps) {
  return (
    <header className="promptstacks-head">
      <label className="promptstacks-name">
        Name
        <input value={draftName} disabled={readOnly || busy} onChange={(e) => onNameChange(e.target.value)} />
      </label>
      <div className="promptstacks-head-actions">
        {readOnly ? (
          <Button variant="outline-create" onClick={() => void onClone()} disabled={busy}>
            Clone to edit
          </Button>
        ) : (
          <>
            <Button variant="primary" onClick={() => void onSave()} disabled={busy || !dirty}>
              Save
            </Button>
            <Button variant="quiet" onClick={onDiscard} disabled={busy || !dirty}>
              Discard
            </Button>
            <Button variant="quiet" onClick={() => void onDelete()} disabled={busy}>
              Delete
            </Button>
          </>
        )}
        <Button variant="quiet" onClick={() => void onCopyAnalysis()} disabled={busy}>
          {copied ? 'Copied' : 'Copy analysis'}
        </Button>
        <Button variant="quiet" onClick={() => void onSetDefault()} disabled={busy}>
          {isDefault ? 'Clear default' : 'Set default'}
        </Button>
        {saved && !dirty && <span className="promptstacks-saved">Saved</span>}
      </div>
    </header>
  );
}

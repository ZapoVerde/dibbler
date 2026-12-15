/**
 * @file frontend/src/components/settings/connections/text/TextConnectionActions.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — save/cancel/activate/test/delete bar and its status lines
 * @description
 * The action row at the bottom of the text-connection form, plus the save/test status text beneath
 * it. Which buttons appear depends on whether the draft is new, whether a row is selected, and
 * whether it is already active or the fallback; all of those are read from props. The buttons only
 * call the owner's handlers — it performs no IO and holds no state.
 *
 * @api-declaration
 *   TextConnectionActions — props: draft, busy, isNew, selected, save, onCancel, runTest, activate,
 *   setFallback, clearFallback, remove, status, test. Renders the button row and status/test lines.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { ConnectionTestResult, LlmConnectionSummary } from '../../../../api/types';
import { Button, StatusText } from '../../../../ui';
import type { Draft } from './textConnectionFormat';

interface TextConnectionActionsProps {
  draft: Draft;
  busy: boolean;
  isNew: boolean;
  selected: LlmConnectionSummary | null;
  save: () => void;
  onCancel: () => void;
  runTest: () => void;
  activate: () => void;
  setFallback: () => void;
  clearFallback: () => void;
  remove: () => void;
  status: string;
  test: ConnectionTestResult | null;
}

export function TextConnectionActions({
  draft,
  busy,
  isNew,
  selected,
  save,
  onCancel,
  runTest,
  activate,
  setFallback,
  clearFallback,
  remove,
  status,
  test,
}: TextConnectionActionsProps) {
  return (
    <>
      <div className="settings-row">
        <Button onClick={save} disabled={busy || !draft.name.trim() || !draft.model.trim()}>{busy ? 'Saving…' : 'Save'}</Button>
        {isNew && <Button variant="quiet" onClick={onCancel} disabled={busy}>Cancel</Button>}
        {!isNew && <Button variant="quiet" onClick={runTest} disabled={busy}>Test</Button>}
        {!isNew && selected && !selected.isActive && <Button variant="quiet" onClick={activate} disabled={busy}>Set as chat default</Button>}
        {!isNew && selected && !selected.isActive && !selected.isFallback && (
          <Button variant="quiet" onClick={setFallback} disabled={busy}>Set as fallback</Button>
        )}
        {!isNew && selected?.isFallback && (
          <Button variant="quiet" onClick={clearFallback} disabled={busy}>Clear fallback</Button>
        )}
        {!isNew && <Button variant="quiet" onClick={remove} disabled={busy}>Delete</Button>}
      </div>
      {status && <StatusText>{status}</StatusText>}
      {test && (
        <StatusText>
          {test.ok ? `Test passed in ${test.latencyMs}ms${test.reply ? ` — “${test.reply}”` : ''}` : `Test failed in ${test.latencyMs}ms: ${test.error}`}
        </StatusText>
      )}
    </>
  );
}

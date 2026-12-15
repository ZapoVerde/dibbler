/**
 * @file frontend/src/views/chat/ChatSettingsPromptSection.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the prompt-stack picker and instruction-set list
 * @description
 * The contiguous prompt block of ChatSettings moved verbatim: the stack select, its preview
 * action and the reusable instruction-set fieldset. It owns no state or API; the stack's selection,
 * the preview's busy/error flags and the preset list all arrive from ChatSettings.
 *
 * @api-declaration
 * ChatSettingsPromptSection (default) — props: the prompt-stack value/touched setter, stack rows,
 *   preview flags and onPreview, plus presets and their pick/remove/save callbacks.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { Button } from '../../ui';
import type { PromptPreset, PromptStack } from '../../api/types';

interface ChatSettingsPromptSectionProps {
  promptStackId: string;
  setPromptStackId: (id: string) => void;
  setPromptStackTouched: (touched: boolean) => void;
  promptStacks: PromptStack[];
  previewBusy: boolean;
  previewError: string;
  previewPromptStack: () => void;
  presets: PromptPreset[];
  setSystem: (content: string) => void;
  removePreset: (presetId: string) => void;
  saveCurrentAsPreset: () => void;
}

export default function ChatSettingsPromptSection({
  promptStackId,
  setPromptStackId,
  setPromptStackTouched,
  promptStacks,
  previewBusy,
  previewError,
  previewPromptStack,
  presets,
  setSystem,
  removePreset,
  saveCurrentAsPreset,
}: ChatSettingsPromptSectionProps) {
  return (
    <>
      <label>
        Prompt stack
        <select
          value={promptStackId}
          onChange={(e) => {
            setPromptStackId(e.target.value);
            setPromptStackTouched(true);
          }}
        >
          <option value="">(none — date + system + memory)</option>
          {promptStacks.map((stack) => (
            <option key={stack.stackId} value={stack.stackId}>
              {stack.name}{stack.isBuiltin ? ' (built-in)' : ''}{stack.isDefault ? ' — default' : ''}
            </option>
          ))}
        </select>
        <span className="model-connection-note">
          A stack assembles date, system, memory and history in its saved order. Preview shows the exact block.
        </span>
      </label>

      <div className="prompt-preview-actions">
        <Button type="button" variant="quiet" onClick={() => void previewPromptStack()} disabled={previewBusy}>
          {previewBusy ? 'Building preview…' : 'Preview context'}
        </Button>
        {previewError && <span className="prompt-preview-error">{previewError}</span>}
      </div>

      <fieldset className="preset-list">
        <legend>Instruction sets</legend>
        {presets.length === 0 && <div className="empty-state small">No saved instruction sets yet.</div>}
        {presets.map((preset) => (
          <div key={preset.presetId} className="preset-row" onClick={() => setSystem(preset.content)}>
            <span className="preset-row-name">{preset.name}</span>
            <button
              className="preset-row-delete"
              title="Delete instruction set"
              onClick={(e) => {
                e.stopPropagation();
                removePreset(preset.presetId);
              }}
            >
              &times;
            </button>
          </div>
        ))}
        <button type="button" className="save-preset-btn" onClick={saveCurrentAsPreset}>
          + Save current as preset
        </button>
      </fieldset>
    </>
  );
}

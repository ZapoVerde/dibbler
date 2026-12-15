/**
 * @file frontend/src/components/settings/connections/text/TextModelPicker.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — the model input with its app-drawn suggestion list
 * @description
 * The Model field of the text-connection form: a combobox input plus, when the provider exposes a
 * catalog, a "Browse models" button and an app-drawn option list. Suggestions are deliberately not
 * <datalist>: phone browsers either hide the native list behind an undiscoverable affordance or stop
 * showing it once the soft keyboard is open. The input stays focused while an option is tapped so
 * the soft keyboard does not close and shift the page between tap and click.
 *
 * It performs no IO and holds no state; opening, filtering and the catalog itself are the owner's.
 * The only refs and effects here are the rendering's own: keeping the list in view and closing it
 * on an outside tap.
 *
 * @api-declaration
 *   TextModelPicker — props: draft, update, catalog, catalogStatus, modelOpen, setModelOpen,
 *   modelFilter, setModelFilter, filteredModels, visibleModels, busy, catalogBusy, loadModels,
 *   hasCatalog. Renders the field; the owner decides what the catalog contains and when it opens.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import { useEffect, useRef } from 'react';
import type { ProfileModelsResult } from '../../../../api/types';
import { Button, Input, StatusText } from '../../../../ui';
import type { Draft } from './textConnectionFormat';

interface TextModelPickerProps {
  draft: Draft;
  update: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
  catalog: ProfileModelsResult | null;
  catalogStatus: string;
  modelOpen: boolean;
  setModelOpen: (open: boolean) => void;
  modelFilter: string;
  setModelFilter: (filter: string) => void;
  filteredModels: ProfileModelsResult['models'];
  visibleModels: ProfileModelsResult['models'];
  busy: boolean;
  catalogBusy: boolean;
  loadModels: () => void;
  hasCatalog: boolean;
}

export function TextModelPicker({
  draft,
  update,
  catalog,
  catalogStatus,
  modelOpen,
  setModelOpen,
  modelFilter,
  setModelFilter,
  filteredModels,
  visibleModels,
  busy,
  catalogBusy,
  loadModels,
  hasCatalog,
}: TextModelPickerProps) {
  const modelFieldRef = useRef<HTMLDivElement>(null);
  const modelListRef = useRef<HTMLDivElement>(null);
  const modelInputRef = useRef<HTMLInputElement>(null);

  // Keep the list in view when it opens under a focused field on a phone. The browser has already
  // scrolled the input above the keyboard; without this the options start just below the fold.
  useEffect(() => {
    if (!modelOpen) return;
    const frame = window.requestAnimationFrame(() => {
      modelListRef.current?.scrollIntoView({ block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [modelOpen]);

  // Close on an outside tap instead of on blur: the list itself needs to keep its scroll gesture,
  // and on a phone a touch inside it must not dismiss the picker before the option is chosen.
  useEffect(() => {
    if (!modelOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (!modelFieldRef.current?.contains(event.target as Node)) setModelOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [modelOpen]);

  return (
    <div className="connection-field" ref={modelFieldRef}>
      <label htmlFor="connection-model">Model</label>
      <div className="connection-editor__model-row">
        <Input
          ref={modelInputRef}
          id="connection-model"
          value={draft.model}
          onChange={(e) => {
            update('model', e.target.value);
            setModelFilter(e.target.value);
            setModelOpen(true);
          }}
          onFocus={() => {
            setModelFilter('');
            if (catalog?.models.length) setModelOpen(true);
          }}
          onClick={() => {
            if (catalog?.models.length) setModelOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setModelOpen(false);
          }}
          placeholder="Choose a model or type an id"
          autoComplete="off"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={modelOpen}
          aria-controls="connection-model-options"
        />
        {hasCatalog && (
          <Button
            type="button"
            size="sm"
            variant="quiet"
            onClick={loadModels}
            disabled={busy || catalogBusy}
          >
            {catalogBusy ? 'Loading…' : catalog ? 'Reload models' : 'Browse models'}
          </Button>
        )}
      </div>
      {modelOpen && catalog && (
        <div
          className="connection-editor__model-list"
          id="connection-model-options"
          role="listbox"
          aria-label="Models"
          ref={modelListRef}
        >
          {visibleModels.length === 0 ? (
            <p className="connection-editor__model-empty">
              No models match “{modelFilter}”. You can still type this id and save it.
            </p>
          ) : (
            <>
              {visibleModels.map((model) => (
                <button
                  key={model.id}
                  type="button"
                  role="option"
                  aria-selected={model.id === draft.model}
                  className={`connection-editor__model-option${model.id === draft.model ? ' is-selected' : ''}`}
                  // Keep the input focused so the soft keyboard does not close (and shift the
                  // page) between the tap and the click. A scroll gesture never fires mousedown.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    update('model', model.id);
                    setModelOpen(false);
                    setModelFilter('');
                    // Selection is done; on a phone this also dismisses the soft keyboard.
                    modelInputRef.current?.blur();
                  }}
                >
                  {model.id}
                </button>
              ))}
              {filteredModels.length > visibleModels.length && (
                <p className="connection-editor__model-empty">
                  Showing {visibleModels.length} of {filteredModels.length} models — keep typing to narrow.
                </p>
              )}
            </>
          )}
        </div>
      )}
      {catalogStatus && <StatusText>{catalogStatus}</StatusText>}
    </div>
  );
}

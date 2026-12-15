/**
 * @file frontend/src/views/vision/ReaderPanel.tsx
 * @stamp 2026-11-22
 * @architectural-role Pure Presentation — the collapsible Reader settings disclosure
 * @description
 * Draws the primary/fallback model pickers, the model filter, the editable prompt, and the save
 * actions. It owns no state: every value and setter comes from VisionView, which is the single
 * owner of the loaded config and the in-flight save.
 *
 * This is setup, not the page's work, so it sits collapsed at the foot of the page rather than at
 * the top: the feed is what a visit opens on, and which model reads the images is one click away.
 * The collapsed bar shows the saved primary and fallback so the current reader is readable without
 * expanding it. A native `<details>` owns the toggle, so no open state is stored here — the panel
 * stays mounted with its tab, so an expansion survives moving between tabs and back.
 *
 * @api-declaration
 * ReaderPanel — props are the Reader form's current values plus their setters and save handler.
 * @contract
 *   assertions:
 *     purity:          pure (props in, JSX out)
 *     state_ownership: []
 *     external_io:     []
 */

import type { VisionConfig, VisionProfileCatalog } from '../../api/types';
import { optionsByConnection } from '../visionFormat';

interface ReaderPanelProps {
  config: VisionConfig | null;
  catalogs: VisionProfileCatalog[];
  modelId: string;
  setModelId: (value: string) => void;
  fallbackModelId: string;
  setFallbackModelId: (value: string) => void;
  modelFilter: string;
  setModelFilter: (value: string) => void;
  prompt: string;
  setPrompt: (value: string) => void;
  saving: boolean;
  saveSettings: () => void;
  /** The last save's outcome, rendered beside the buttons that produced it. The page-level banner
   *  is at the top, which is off-screen from here, so the settings report their own save. */
  feedback: { tone: 'ok' | 'error'; text: string } | null;
}

/** The catalog ids are `<connection-id>:<model>`; the bar only has room for the model. */
function shortModel(id: string): string {
  const colon = id.indexOf(':');
  return colon === -1 ? id : id.slice(colon + 1);
}

export default function ReaderPanel({
  config,
  catalogs,
  modelId,
  setModelId,
  fallbackModelId,
  setFallbackModelId,
  modelFilter,
  setModelFilter,
  prompt,
  setPrompt,
  saving,
  saveSettings,
  feedback,
}: ReaderPanelProps) {
  // The bar reports what is currently in the form, so a collapsed panel never implies a change was
  // saved when it is still only typed.
  const dirty =
    config !== null &&
    (prompt !== config.prompt ||
      modelId !== (config.modelId ?? '') ||
      fallbackModelId !== (config.fallbackModelId ?? ''));

  return (
    <details className="vision-settings">
      <summary className="vision-settings-summary">
        <span className="vision-settings-title">Reader settings</span>
        <span className="vision-settings-state">
          {modelId ? shortModel(modelId) : 'No model configured'}
          {fallbackModelId ? ` · fallback ${shortModel(fallbackModelId)}` : ''}
        </span>
        {dirty && <span className="vision-settings-dirty">unsaved</span>}
        <span className="vision-settings-arrow" aria-hidden="true" />
      </summary>

      <div className="vision-settings-body">
        <p className="vision-hint">
          The prompt is editable. It must keep the transcribe-only instruction — the balance check only
          works if the model reports what is printed rather than reasoning about it.
        </p>

        {/* Primary and fallback side by side: they are one decision (which model reads the
            image, and what covers it), and splitting them across the card made the fallback look
            like an afterthought.

            Both list every connection's real catalog, grouped by connection. The previous version
            offered exactly one model per connection — whatever DIBBLER_LLM_PROFILES named — so
            an install configured with OpenRouter's flash-lite could not select gemini-4-argon at
            all, which was a picker bug, not a configuration one. */}
        <div className="vision-model-pair">
          <label className="vision-model">
            Primary
            <select
              value={modelId}
              onChange={(event) => {
                const next = event.target.value;
                setModelId(next);
                // Choosing the current fallback as primary would leave two identical entries,
                // i.e. "retry the same thing that just failed". Clear it here so the select can
                // never show a value its option list filters out.
                if (fallbackModelId === next) setFallbackModelId('');
              }}
              disabled={!config?.models.length}
            >
              {!config?.models.length && <option value="">No model configured</option>}
              {!modelId && config?.models.length ? <option value="">Select a model…</option> : null}
              {optionsByConnection(catalogs, config, modelId, undefined, modelFilter)
                .filter((group) => !group.empty)
                .map((group) => (
                  <optgroup key={group.connectionId} label={group.connectionName}>
                    {group.ids.map((id) => (
                      <option key={id} value={id}>
                        {id.slice(group.connectionId.length + 1)}
                      </option>
                    ))}
                  </optgroup>
                ))}
            </select>
          </label>

          <label className="vision-model">
            Fallback
            <select
              value={fallbackModelId}
              onChange={(event) => setFallbackModelId(event.target.value)}
              disabled={!config?.models.length}
            >
              <option value="">None</option>
              {optionsByConnection(catalogs, config, fallbackModelId, modelId, modelFilter)
                .filter((group) => !group.empty)
                .map((group) => (
                  <optgroup key={group.connectionId} label={group.connectionName}>
                    {group.ids.map((id) => (
                      <option key={id} value={id}>
                        {id.slice(group.connectionId.length + 1)}
                      </option>
                    ))}
                  </optgroup>
                ))}
            </select>
          </label>

          <label className="vision-model vision-model-filter">
            Filter models
            <input
              type="search"
              placeholder="e.g. gemini-4"
              value={modelFilter}
              onChange={(event) => setModelFilter(event.target.value)}
            />
          </label>
        </div>

        {catalogs.length > 0 && catalogs.some((c) => c.error) && (
          <p className="vision-hint vision-catalog-warn">
            {catalogs
              .filter((c) => c.error)
              .map((c) => `${c.connectionName}: could not list its models (${c.error}) — only its configured model is offered`)
              .join('; ')}
          </p>
        )}

        <p className="vision-hint vision-fallback-note">
          The fallback is used only when the primary is rate-limited or unreachable — never because a
          receipt didn't balance. With none selected, a failed read surfaces as an error and nothing
          is written.
        </p>

        <label className="vision-prompt-label">
          Prompt
          <textarea
            className="vision-prompt"
            rows={12}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            spellCheck={false}
          />
        </label>

        <div className="vision-actions">
          <button className="vision-btn primary" onClick={saveSettings} disabled={saving || !prompt.trim()}>
            {saving ? 'Saving…' : 'Save settings'}
          </button>
          <button
            className="vision-btn"
            onClick={() => config && setPrompt(config.defaultPrompt)}
            disabled={!config || prompt === config.defaultPrompt}
          >
            Reset prompt
          </button>
          <span className="vision-hint">
            Images are stored at <code>{config?.imageDir ?? '(not configured)'}</code>
          </span>
        </div>

        {feedback && (!dirty || feedback.tone === 'error') && (
          <p
            className={`vision-settings-feedback ${feedback.tone}`}
            role={feedback.tone === 'error' ? 'alert' : 'status'}
          >
            {feedback.text}
          </p>
        )}
      </div>
    </details>
  );
}

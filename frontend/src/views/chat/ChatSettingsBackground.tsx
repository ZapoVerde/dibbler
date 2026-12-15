/**
 * @file frontend/src/views/chat/ChatSettingsBackground.tsx
 * @stamp 2026-11-13
 * @architectural-role Pure Presentation — the living backdrop toggle and fixed-tint picker
 * @description
 * Two layers in one place: **Living** is the server-side theme the worker paints from the
 * conversation; the swatches are the local fixed tint from `useChatBackdrop`. Choosing a tint while
 * Living is on turns Living off, so the generated image and the tint never compete for the layer.
 *
 * The picker owns no state and performs no calls; the theme state, image readiness and setters
 * arrive as props. The status line deliberately names the current theme rather than saying
 * "generating": a person can tell whether the image is still being painted or already showing.
 *
 * @api-declaration
 *   ChatSettingsBackground (default) — props: value, onChange, disabled, theme, onLivingChange
 *
 * @contract
 *   assertions:
 *     purity:          pure (handlers call the props; no IO)
 *     state_ownership: []
 *     external_io:     []
 */

import { CHAT_BACKDROPS, type ChatBackdropId } from '../../theme/backdrops';
import type { ChatThemeState } from '../../api/types';
import './ChatSettingsBackground.css';

interface ChatSettingsBackgroundProps {
  value: ChatBackdropId | null;
  onChange: (id: ChatBackdropId | null) => void;
  /** True before the chat exists: neither a backdrop nor a living theme can be stored yet. */
  disabled: boolean;
  /** The server-side living theme, or null before the first fetch. */
  theme: ChatThemeState | null;
  onLivingChange: (enabled: boolean) => void;
}

export default function ChatSettingsBackground({
  value,
  onChange,
  disabled,
  theme,
  onLivingChange,
}: ChatSettingsBackgroundProps) {
  const current = theme?.themes.find((candidate) => candidate.themeId === theme.currentThemeId);

  let status = 'Off — choose a fixed tint below.';
  if (theme?.enabled) {
    if (theme.error) status = theme.error;
    else if (current?.status === 'ready') status = `Current: “${current.name}”`;
    else if (current) status = `Painting “${current.name}”…`;
    else status = 'Watching this chat for a scene…';
  }

  function choose(next: ChatBackdropId | null) {
    if (theme?.enabled) onLivingChange(false);
    onChange(next);
  }

  function surprise() {
    const options = CHAT_BACKDROPS.filter((backdrop) => backdrop.id !== value);
    const pick = options[Math.floor(Math.random() * options.length)];
    if (pick) choose(pick.id);
  }

  return (
    <div className="chat-settings-background">
      <span className="chat-settings-background-title">Background</span>

      <div className={`chat-settings-living${theme?.enabled ? ' is-on' : ''}`}>
        <label className="chat-settings-living-toggle">
          <input
            type="checkbox"
            checked={theme?.enabled ?? false}
            disabled={disabled}
            onChange={(event) => onLivingChange(event.target.checked)}
          />
          <span>Living backdrop</span>
        </label>
        <span className="chat-settings-living-status">{status}</span>
      </div>

      <div className="chat-settings-swatches" role="group" aria-label="Fixed chat background">
        {CHAT_BACKDROPS.map((backdrop) => (
          <button
            key={backdrop.id}
            type="button"
            className={`backdrop-swatch chat-backdrop--${backdrop.id}`}
            aria-label={backdrop.label}
            aria-pressed={value === backdrop.id}
            title={backdrop.hint}
            disabled={disabled}
            onClick={() => choose(backdrop.id)}
          />
        ))}
      </div>

      <div className="chat-settings-background-actions">
        <button
          type="button"
          className="chat-settings-background-none"
          aria-pressed={value === null}
          disabled={disabled}
          onClick={() => choose(null)}
        >
          None
        </button>
        <button
          type="button"
          className="chat-settings-background-shuffle"
          disabled={disabled || CHAT_BACKDROPS.length < 2}
          onClick={surprise}
        >
          Surprise me
        </button>
      </div>

      <span className="chat-settings-background-note">
        {disabled
          ? 'Send a first message to give this chat a backdrop.'
          : 'Living paints a scene from this chat through the configured image model. A fixed tint is stored in this browser; picking one turns Living off.'}
      </span>
    </div>
  );
}

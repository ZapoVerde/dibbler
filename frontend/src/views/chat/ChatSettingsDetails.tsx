/**
 * @file frontend/src/views/chat/ChatSettingsDetails.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the numeric limits and folder fields of ChatSettings
 * @description
 * The contiguous temperature/max-tokens row and folder select moved verbatim out of ChatSettings.
 * Values and setters arrive as props; it owns no state and performs no calls.
 *
 * @api-declaration
 * ChatSettingsDetails (default) — props: temperature/maxTokens/folderId values and setters, plus
 *   the folder rows.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { Folder } from '../../api/types';

interface ChatSettingsDetailsProps {
  temperature: string;
  setTemperature: (value: string) => void;
  maxTokens: string;
  setMaxTokens: (value: string) => void;
  folderId: string;
  setFolderId: (id: string) => void;
  folders: Folder[];
}

export default function ChatSettingsDetails({
  temperature,
  setTemperature,
  maxTokens,
  setMaxTokens,
  folderId,
  setFolderId,
  folders,
}: ChatSettingsDetailsProps) {
  return (
    <>
      <div className="settings-row">
        <label>
          Temperature
          <input value={temperature} onChange={(e) => setTemperature(e.target.value)} placeholder="default" />
        </label>
        <label>
          Max tokens
          <input value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} placeholder="default" />
        </label>
      </div>

      <label>
        Folder
        <select value={folderId} onChange={(e) => setFolderId(e.target.value)}>
          <option value="">(none)</option>
          {folders.map((f) => (
            <option key={f.folderId} value={f.folderId}>
              {f.name}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

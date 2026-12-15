/**
 * @file frontend/src/views/chat/ChatSettingsConnectionSection.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the per-chat connection and model selectors
 * @description
 * The contiguous connection/model block of ChatSettings moved verbatim. It draws whichever
 * connection the chat would use and the model catalog fetched for it; the selection and every
 * option/error arrive as props. It owns no state and makes no calls.
 *
 * @api-declaration
 * ChatSettingsConnectionSection (default) — props: connection/model values and setters, the
 *   household connection options, the active connection id, model options and the load error.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { formatPricePerMillion } from '../../api/pricing';
import type { ProfileModelsResult } from '../../api/types';

interface ChatSettingsConnectionSectionProps {
  connectionId: string;
  setConnectionId: (id: string) => void;
  connectionOptions: { id: string; name: string; model: string }[];
  activeConnectionId: string;
  model: string;
  setModel: (model: string) => void;
  modelOptions: ProfileModelsResult['models'];
  modelsError: string;
}

export default function ChatSettingsConnectionSection({
  connectionId,
  setConnectionId,
  connectionOptions,
  activeConnectionId,
  model,
  setModel,
  modelOptions,
  modelsError,
}: ChatSettingsConnectionSectionProps) {
  return (
    <>
      <label>
        Connection
        <select value={connectionId} onChange={(e) => setConnectionId(e.target.value)}>
          <option value="">
            (household default{connectionOptions.find((option) => option.id === activeConnectionId)?.name
              ? ` — ${connectionOptions.find((option) => option.id === activeConnectionId)!.name}`
              : ''})
          </option>
          {connectionOptions.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </select>
        <span className="model-connection-note">Workspace default set in Connections; this only affects this chat.</span>
      </label>

      <label>
        Model
        <select value={model} onChange={(e) => setModel(e.target.value)}>
          <option value="">(connection default)</option>
          {[model, ...modelOptions.map((m) => m.id)]
            .filter(Boolean)
            .filter((id, i, ids) => ids.indexOf(id) === i)
            .map((id) => {
              const opt = modelOptions.find((m) => m.id === id);
              return (
                <option key={id} value={id}>
                  {id}
                  {opt?.pricing
                    ? ` — ${formatPricePerMillion(opt.pricing.prompt)} in / ${formatPricePerMillion(opt.pricing.completion)} out per 1M tok`
                    : ''}
                </option>
              );
            })}
        </select>
        {modelsError && <div className="error-banner">{modelsError}</div>}
      </label>
    </>
  );
}

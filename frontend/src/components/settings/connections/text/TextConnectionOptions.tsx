/**
 * @file frontend/src/components/settings/connections/text/TextConnectionOptions.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — vision, reasoning-carry, and OpenRouter routing options
 * @description
 * Draws the optional second half of the text-connection form: the vision checkbox, the
 * reasoning-between-turns policy (hidden for Anthropic, whose adapter has no signed-thinking
 * storage yet), and for OpenRouter the primary/fallback provider inputs, the retry toggle and the
 * quantization list. The non-OpenRouter kinds deliberately show none of the routing fields,
 * because those keys may not be present in their saved payload. Every change is forwarded to the
 * owner's `update`; it performs no IO and holds no state.
 *
 * @api-declaration
 *   TextConnectionOptions — props: draft (Draft), update (key, value). Renders the options that
 *   depend on the draft's kind.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import { Input, Select } from '../../../../ui';
import { isOpenRouter, type Draft } from './textConnectionFormat';

interface TextConnectionOptionsProps {
  draft: Draft;
  update: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
}

export function TextConnectionOptions({ draft, update }: TextConnectionOptionsProps) {
  return (
    <>
      <label>
        <input type="checkbox" checked={draft.supportsVision} onChange={(e) => update('supportsVision', e.target.checked)} />{' '}
        This connection can read images
      </label>
      {draft.kind !== 'anthropic' && (
        <label>
          Reasoning between turns
          <Select
            value={draft.reasoningHistory}
            onChange={(e) => update('reasoningHistory', e.target.value as Draft['reasoningHistory'])}
          >
            <option value="enabled">Enabled — replay every prior reply&apos;s reasoning</option>
            <option value="tool-call-turns">Tool-call turns only — replay replies whose turn used a tool</option>
            <option value="disabled">Disabled — never replay reasoning between turns</option>
          </Select>
        </label>
      )}
      {isOpenRouter(draft.kind) && (
        <>
          <label>Primary provider<Input value={draft.providerPrimary} onChange={(e) => update('providerPrimary', e.target.value)} placeholder="e.g. Fireworks" /></label>
          <label>Fallback provider<Input value={draft.providerFallback} onChange={(e) => update('providerFallback', e.target.value)} placeholder="optional" /></label>
          <label>
            <input type="checkbox" checked={draft.allowFallbacks} onChange={(e) => update('allowFallbacks', e.target.checked)} />{' '}
            Retry the fallback provider once on failure
          </label>
          <label>Quantizations<Input value={draft.quantizations} onChange={(e) => update('quantizations', e.target.value)} placeholder="fp8, bf16" /></label>
        </>
      )}
    </>
  );
}

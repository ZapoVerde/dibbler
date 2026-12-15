/**
 * @file frontend/src/components/settings/connections/text/TextConnectionFields.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — name, provider, base URL and API-key fields of the text connection form
 * @description
 * Draws the top of the text-connection form: the name input, the provider select, the note that a
 * shared-key kind resolves its credential under Settings → Credentials, and the conditional base URL
 * and write-only API key inputs. Which fields appear is decided from `draft.kind`; every keystroke is
 * forwarded to the owner's `update` and provider changes to `chooseKind`, which also clears the stale
 * catalog. It performs no IO and holds no state.
 *
 * @api-declaration
 *   TextConnectionFields — props: draft (Draft), isNew (boolean), update (key, value),
 *   chooseKind (kind), resetCatalog (), providerCredentialMissing (boolean). Renders the fields and
 *   the shared-credential warning, never saving on its own.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { LlmConnectionKind } from '../../../../api/types';
import { Input, Select, StatusText } from '../../../../ui';
import { KINDS, hasSharedKey, kindMeta, needsOwnKey, type Draft } from './textConnectionFormat';

interface TextConnectionFieldsProps {
  draft: Draft;
  isNew: boolean;
  update: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
  chooseKind: (kind: LlmConnectionKind) => void;
  resetCatalog: () => void;
  providerCredentialMissing: boolean;
}

export function TextConnectionFields({
  draft,
  isNew,
  update,
  chooseKind,
  resetCatalog,
  providerCredentialMissing,
}: TextConnectionFieldsProps) {
  return (
    <>
      {providerCredentialMissing && (
        <div className="error-banner">
          This connection's shared credential is not configured. Add it under Settings → Credentials.
        </div>
      )}
      <label>Name<Input value={draft.name} onChange={(e) => update('name', e.target.value)} /></label>
      <label>Provider
        <Select value={draft.kind} onChange={(e) => chooseKind(e.target.value as LlmConnectionKind)}>
          {KINDS.map((kind) => <option key={kind.id} value={kind.id}>{kind.label}</option>)}
        </Select>
      </label>
      {hasSharedKey(draft.kind) && (
        <StatusText>
          {kindMeta(draft.kind).name} uses the shared key configured under Settings → Credentials.
        </StatusText>
      )}
      {draft.kind === 'openai-compatible' && (
        <label>
          Base URL
          <Input
            value={draft.baseUrl}
            onChange={(e) => { update('baseUrl', e.target.value); resetCatalog(); }}
            placeholder="https://api.example.com/v1"
          />
        </label>
      )}
      {needsOwnKey(draft.kind) && (
        <label>
          {isNew ? 'API key' : 'New API key (leave blank to keep the stored one)'}
          <Input
            type="password"
            value={draft.apiKey}
            onChange={(e) => { update('apiKey', e.target.value); resetCatalog(); }}
          />
        </label>
      )}
    </>
  );
}

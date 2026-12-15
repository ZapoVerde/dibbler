/**
 * @file frontend/src/components/UnlockGate.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the deployment-key gate; holds only the typed key draft
 * @description
 * The full-app gate shown before anything else renders: a single password field for the deployment
 * API key (DIBBLER_API_KEYS) and an Unlock button. Submitting — by Enter or the button — trims the
 * draft, ignores it if it is empty, and hands the trimmed value to `onUnlock`; everything after
 * that (persisting the key, retrying requests, deciding whether it was accepted) belongs to the
 * caller.
 *
 * It deliberately does not persist the key. App.tsx writes it to localStorage, not this component:
 * the key is a per-device shared key rather than the higher-blast-radius admin key, so the
 * caller treats persistence as an acceptable convenience, and keeping that decision there means
 * this module never reads or writes storage. It also does no validation beyond "not blank" and
 * calls no API — a wrong key is discovered by the caller, not here.
 *
 * The only state is the string currently being typed in the input. That is the rendering's own
 * business (a draft field, per docs/conventions.md's boundary table), not domain state the rest of
 * the app cares about, so it does not make this a Stateful Owner.
 *
 * @api-declaration
 *   UnlockGate — default export; renders the key form and calls `onUnlock(trimmedKey)` on submit
 *     when the draft is non-empty. Owns only the draft input value via useState.
 *   UnlockGateProps — the props interface (module-local): `onUnlock: (key: string) => void`, the
 *     caller's callback receiving the non-empty, trimmed key.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out; holds only the typed-key draft in local useState)
 *     state_ownership: []
 *     external_io:     []
 */
import { useState } from 'react';
import { Button, Input } from '../ui';

interface UnlockGateProps {
  onUnlock: (key: string) => void;
}

/** Blocks the whole app until an install API key (DIBBLER_API_KEYS) is entered. Persisted to
 *  localStorage by the caller (App.tsx) — this is a per-device shared key, not the higher-
 *  blast-radius admin key, so persisting it is an acceptable convenience. */
export default function UnlockGate({ onUnlock }: UnlockGateProps) {
  const [key, setKey] = useState('');

  return (
    <div className="unlock-gate">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (key.trim()) onUnlock(key.trim());
        }}
      >
        <h1>Dibbler</h1>
        <label>
          API key
          <br />
          <Input
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            autoFocus
          />
        </label>
        <br />
        <Button type="submit" variant="primary">
          Unlock
        </Button>
      </form>
    </div>
  );
}

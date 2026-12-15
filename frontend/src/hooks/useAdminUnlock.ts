/**
 * @file frontend/src/hooks/useAdminUnlock.ts
 * @stamp 2026-10-28
 * @architectural-role Stateful Owner — the shared admin-key unlock gate for every admin settings view
 * @description
 * Extracted from SettingsView's inline mount-time probe now that the old single Settings tab has
 * been split into focused views (Settings, Connections, Chat Memory, Integrations). Each view owns
 * what "loaded" means through attemptLoad; this hook owns only the key/checking/unlocked/loadError
 * state machine around calling it.
 *
 * Under Cloudflare Access, httpServer.ts's isAdminAuthorized trusts the Access identity directly —
 * a second manually-typed secret on top of Access would be redundant friction, not real defense in
 * depth, for an install app. So on mount this probes with no key at all; if Access already covers
 * it, the view unlocks immediately and the key form never appears.
 *
 * The key is deliberately never written to localStorage: unlike the deployment API key gating the
 * rest of the app, this one can rotate every other credential in the system. It is held in a
 * module-level variable for the life of the page, though, so entering it once unlocks every other
 * settings view already open (and is reused by any opened later until reload).
 *
 * @api-declaration
 * useAdminUnlock(attemptLoad) -> { adminKey, setAdminKey, checking, unlocked, loadError, load }
 *   attemptLoad(key) is whatever per-view fetch(es) prove the key works; load() re-runs it with the
 *   currently typed key (the manual Load button's handler).
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state, calls the given attemptLoad)
 *     state_ownership: [in-session admin key + its listener set, checking/unlocked/loadError React state]
 *     external_io:     []
 */
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';

export type AdminAttemptResult = { ok: true } | { ok: false; error: unknown };

// Shared across every mounted settings view, cleared on reload/close. Never localStorage.
let sessionAdminKey = '';
const unlockListeners = new Set<(key: string) => void>();

function publishAdminKey(key: string, origin: ((key: string) => void) | null) {
  sessionAdminKey = key;
  for (const listener of unlockListeners) {
    if (listener === origin) continue;
    listener(key);
  }
}

export function useAdminUnlock(attemptLoad: (key: string | null) => Promise<AdminAttemptResult>) {
  const [adminKey, setAdminKeyState] = useState(sessionAdminKey);
  const [checking, setChecking] = useState(true);
  const [unlocked, setUnlocked] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // This hook's own subscription entry, so publishing a key skips re-running attemptLoad here
  // (and overwriting the drafts this view just initialized).
  const ownListenerRef = useRef<((key: string) => void) | null>(null);
  // attemptLoad closes over this view's state setters and is rebuilt every render; the mount
  // effects below fire once, so they must call the latest one rather than the first.
  const attemptRef = useRef(attemptLoad);
  useEffect(() => {
    attemptRef.current = attemptLoad;
  });

  useEffect(() => {
    (async () => {
      // Probe as an Access identity first, then with a key another settings view already unlocked.
      if ((await attemptRef.current(null)).ok) {
        setUnlocked(true);
        setChecking(false);
        return;
      }
      if (sessionAdminKey && (await attemptRef.current(sessionAdminKey)).ok) {
        setUnlocked(true);
        setChecking(false);
        return;
      }
      setChecking(false);
    })();
  }, []);

  // A key entered in one settings view unlocks the others without asking again.
  useEffect(() => {
    function listener(key: string) {
      void attemptRef.current(key).then((result) => {
        if (!result.ok) return;
        setAdminKeyState(key);
        setUnlocked(true);
        setChecking(false);
        setLoadError(null);
      });
    }
    unlockListeners.add(listener);
    ownListenerRef.current = listener;
    return () => {
      unlockListeners.delete(listener);
      ownListenerRef.current = null;
    };
  }, []);

  function setAdminKey(value: string) {
    setAdminKeyState(value);
  }

  async function load() {
    setLoadError(null);
    const result = await attemptLoad(adminKey);
    if (result.ok) {
      publishAdminKey(adminKey, ownListenerRef.current);
      setUnlocked(true);
      return;
    }
    const err = result.error;
    setLoadError(err instanceof ApiError && err.status === 401 ? 'invalid admin key' : 'error loading settings');
  }

  return { adminKey, setAdminKey, checking, unlocked, loadError, load };
}

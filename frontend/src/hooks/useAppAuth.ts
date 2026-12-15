/**
 * @file frontend/src/hooks/useAppAuth.ts
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — owns the app's auth/bootstrap state, identity flags and backup-warning flag
 * @description
 * The auth half of the app shell: the mount-time `whoami()` probe, the stored-key fallback for
 * deployments Cloudflare Access does not cover, the identity flags that probe returns (`isAdmin`,
 * `flagged`, `currentUserId`), and the once-per-session backup warning.
 *
 * It deliberately does not render anything and knows nothing about tabs or views; `App` reads the
 * returned state and decides which gate or shell to show. The "checking" state is exposed as the
 * whole `auth` union so `App`'s early returns keep their original shape: checking renders nothing,
 * locked renders the unlock gate, and key mode carries the key the API client needs.
 *
 * @api-declaration
 *   useAppAuth() — the auth state (`auth`), the derived `apiKey`, the identity flags
 *     (`isAdmin`, `flagged`, `currentUserId`), the backup-warning flag, and the three handlers
 *     `App` passes down: `unlock`, `dismissBackupWarning`, `onChangeKey` (undefined unless a key
 *     is stored, matching the tab strip's optional change-key action).
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state, browser storage and the /v1/whoami request)
 *     state_ownership: [auth mode and key, isAdmin, flagged, currentUserId, the backup-warning flag]
 *     external_io:     [localStorage, sessionStorage, Dibbler orchestrator /v1/whoami via api/client]
 */
import { useEffect, useState } from 'react';
import { whoami } from '../api/client';

const API_KEY_STORAGE_KEY = 'bb_api_key';
const BACKUP_WARNING_DISMISSED_KEY = 'bb_backup_warning_dismissed';

type AuthState =
  | { mode: 'checking' }
  | { mode: 'sso' }
  | { mode: 'key'; apiKey: string }
  | { mode: 'locked' };

export function useAppAuth() {
  const [auth, setAuth] = useState<AuthState>({ mode: 'checking' });
  // sessionStorage (not localStorage) so this reappears next session rather than being
  // permanently silenced by one click — see BackupWarningModal's own note on why.
  const [showBackupWarning, setShowBackupWarning] = useState(false);
  // users.is_admin from /v1/whoami. Held here rather than in UsageView so Settings' member panel
  // and the Usage tab's Household toggle agree, and so a demotion mid-session can drop both.
  // `flagged` is the same column without the "nobody flagged means everyone" bootstrap rule, and is
  // what gates the private Urge/Quotes sections on a desktop (see io/users.ts's
  // hasPrivateSectionsIn — split off is_admin by migration 0097).
  const [isAdmin, setIsAdmin] = useState(false);
  const [flagged, setFlagged] = useState(false);
  // /v1/whoami's own user id, so shared-list attribution can say "Added by Bob" without showing
  // it on Bob's own screen. Not used for authorisation: the server decides every write.
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);

  useEffect(() => {
    const maybeWarnAboutBackup = (result: { backupConfigured: boolean } | null) => {
      if (result && !result.backupConfigured && !sessionStorage.getItem(BACKUP_WARNING_DISMISSED_KEY)) {
        setShowBackupWarning(true);
      }
    };

    // Probe first: a Cloudflare Access identity (io/accessIdentity.ts) needs no key at all — only
    // fall back to a stored/manual key if Access doesn't cover this request.
    whoami()
      .then((result) => {
        if (result) {
          setAuth({ mode: 'sso' });
          setIsAdmin(result.isAdmin);
          setFlagged(result.flagged);
          setCurrentUserId(result.userId);
          maybeWarnAboutBackup(result);
          return;
        }
        const stored = localStorage.getItem(API_KEY_STORAGE_KEY);
        if (!stored) {
          setAuth({ mode: 'locked' });
          return;
        }
        setAuth({ mode: 'key', apiKey: stored });
        // The unauthenticated probe above only resolves the SSO path — fetch again with the
        // stored key so the 'key' auth path also gets a backupConfigured/isAdmin reading.
        whoami(stored)
          .then((result) => {
            setIsAdmin(result?.isAdmin === true);
            setFlagged(result?.flagged === true);
            setCurrentUserId(result?.userId ?? null);
            maybeWarnAboutBackup(result);
          })
          .catch(() => {});
      })
      .catch(() => setAuth({ mode: 'locked' }));
  }, []);

  const unlock = (key: string) => {
    localStorage.setItem(API_KEY_STORAGE_KEY, key);
    setAuth({ mode: 'key', apiKey: key });
    whoami(key)
      .then((result) => {
        if (result && !result.backupConfigured) setShowBackupWarning(true);
        setIsAdmin(result?.isAdmin === true);
        setFlagged(result?.flagged === true);
        setCurrentUserId(result?.userId ?? null);
      })
      .catch(() => {});
  };

  const dismissBackupWarning = () => {
    sessionStorage.setItem(BACKUP_WARNING_DISMISSED_KEY, 'true');
    setShowBackupWarning(false);
  };

  const forgetStoredKey = () => {
    localStorage.removeItem(API_KEY_STORAGE_KEY);
    setAuth({ mode: 'locked' });
  };

  const apiKey = auth.mode === 'key' ? auth.apiKey : null;

  return {
    auth,
    apiKey,
    isAdmin,
    flagged,
    currentUserId,
    showBackupWarning,
    unlock,
    dismissBackupWarning,
    onChangeKey: auth.mode === 'key' ? forgetStoredKey : undefined,
  };
}

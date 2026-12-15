/**
 * @file frontend/src/hooks/useIdleLock.ts
 * @stamp 2026-11-17
 * @architectural-role IO Wrapper — fires a callback after a period without interaction
 * @description
 * Watches deliberate interaction on the window and calls `onIdle` once when the elapsed quiet
 * period reaches the configured number of minutes. It owns no lock state and clears no keys; the
 * caller decides what "lock" means (components/PrivateSectionLock.tsx puts the Urge/Quotes prompt
 * back, for example).
 *
 * Time away in another browser tab counts as quiet: the interval keeps running (throttled by the
 * browser), and returning to a hidden tab checks the wall clock before doing anything else, so a
 * delayed background timer cannot let the session survive past its deadline. Returning before the
 * deadline counts as presence and starts a fresh window. Pointer movement is throttled so a resting
 * cursor does not churn a timer on every frame; typing, tapping, clicking, wheel use and the start
 * of a scroll gesture all count as activity. Programmatic scrolls are deliberately not watched:
 * chat streaming scrolls the history by itself, and that is not a person being present.
 *
 * Activity is shared across tabs through a small timestamp in localStorage. Without that, a hidden
 * tab's own timer would expire while someone was working in another tab and remove the key out from
 * under them. Each tab stamps presence at most once every few seconds; every tab's check takes the
 * newer of its own clock and the shared one. When the last tab goes quiet, the shared stamp ages and
 * the session locks once.
 *
 * `0` disables the lock, and an effect restart (a new timeout) starts a fresh window.
 *
 * @api-declaration
 * useIdleLock({ enabled, timeoutMinutes, onIdle }) — install/remove the listeners and interval.
 *
 * @contract
 *   assertions:
 *     purity:          impure (DOM listeners, one interval, wall clock, localStorage)
 *     state_ownership: []
 *     external_io:     [window/document events, window.setInterval, localStorage 'bb_session_last_activity']
 */
import { useEffect, useRef } from 'react';

const CHECK_INTERVAL_MS = 5000;
const POINTER_MOVE_THROTTLE_MS = 1000;
const SHARED_ACTIVITY_KEY = 'bb_session_last_activity';
const SHARED_WRITE_INTERVAL_MS = 5000;

interface UseIdleLockOptions {
  enabled: boolean;
  /** Minutes of quiet before `onIdle` fires. 0 disables the lock. */
  timeoutMinutes: number;
  onIdle: () => void;
}

function readSharedActivity(): number {
  try {
    const value = Number(localStorage.getItem(SHARED_ACTIVITY_KEY));
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

function writeSharedActivity(now: number): void {
  try {
    localStorage.setItem(SHARED_ACTIVITY_KEY, String(now));
  } catch {
    // Per-tab timing still works; only cross-tab coordination is lost.
  }
}

export function useIdleLock({ enabled, timeoutMinutes, onIdle }: UseIdleLockOptions): void {
  const idleRef = useRef(onIdle);
  idleRef.current = onIdle;

  useEffect(() => {
    if (!enabled || timeoutMinutes <= 0) return;
    const timeoutMs = timeoutMinutes * 60_000;
    const startedAt = Date.now();
    let lastActivity = startedAt;
    let lastSharedWrite = startedAt;
    let lastPointerMove = 0;
    let fired = false;

    // Mounting is presence, and publishing it keeps a sibling tab's timer from expiring this one.
    writeSharedActivity(startedAt);

    function noteActivity(): void {
      const now = Date.now();
      lastActivity = now;
      if (now - lastSharedWrite < SHARED_WRITE_INTERVAL_MS) return;
      lastSharedWrite = now;
      writeSharedActivity(now);
    }

    function check(): boolean {
      if (fired) return false;
      const lastSeen = Math.max(lastActivity, readSharedActivity());
      if (Date.now() - lastSeen < timeoutMs) return false;
      fired = true;
      idleRef.current();
      return true;
    }

    function onReturn(): void {
      if (document.visibilityState === 'hidden') return;
      // Coming back before the deadline is presence; coming back after it locks immediately rather
      // than waiting for the next interval tick.
      if (!check()) noteActivity();
    }

    function onPointerMove(): void {
      const now = Date.now();
      if (now - lastPointerMove < POINTER_MOVE_THROTTLE_MS) return;
      lastPointerMove = now;
      noteActivity();
    }

    // Deliberate interactions plus reading motions. `scroll` is intentionally absent: a streamed
    // chat scrolls itself, and an automatic scroll must not keep a walked-away session alive.
    const activityEvents = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    for (const event of activityEvents) {
      window.addEventListener(event, noteActivity, { passive: true, capture: true });
    }
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    const interval = window.setInterval(check, CHECK_INTERVAL_MS);

    return () => {
      for (const event of activityEvents) {
        window.removeEventListener(event, noteActivity, { capture: true });
      }
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
      window.clearInterval(interval);
    };
  }, [enabled, timeoutMinutes]);
}

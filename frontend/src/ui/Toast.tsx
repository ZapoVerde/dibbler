/**
 * @file frontend/src/ui/Toast.tsx
 * @stamp 2026-11-16
 * @architectural-role Pure Presentation — renders the app-wide toast queue
 * @description
 * `ToastHost` is mounted once by `App.tsx`, beside `DialogHost`, and renders whatever
 * `ui/toastStore.ts` holds. It is the visible half of the app's one transient-notification surface:
 * inline status lines ("Saved.") stay where the action happened, while outcomes that outlive the
 * control — an added calendar event, a clipboard that refused to write, a delete that succeeded —
 * land here instead of in five different local timers.
 *
 * The stack is always in the DOM with `aria-live="polite"` so the first toast is announced; an
 * absent-then-inserted live region is missed by some screen readers. Each toast pauses its timer
 * while hovered or focused, so an action button cannot disappear under the pointer. The whole body
 * is a dismiss target — tap the toast and it is gone — while the action and close controls stop
 * propagation so using one never dismisses twice. The action dismisses its own toast after running;
 * otherwise the close control or the timer does.
 *
 * `tone` is presentation only — success, info, danger — and maps to the semantic colour tokens.
 *
 * @api-declaration
 *   ToastHost — no props; mount once at the app root. Renders the live region and its toasts.
 *   showToast, dismissToast and the toast types are re-exported through `ui/index.ts`.
 *
 * @contract
 *   assertions:
 *     purity:          pure (reads the external store, renders)
 *     state_ownership: []
 *     external_io:     [the toast store, window timers]
 */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import Button from './Button';
import Icon from './Icon';
import { dismissToast, getToastSnapshot, subscribeToasts, type ToastRecord } from './toastStore';
import './Toast.css';

export function ToastHost(): ReactNode {
  const toasts = useSyncExternalStore(subscribeToasts, getToastSnapshot);

  return (
    <div className="toast-stack" aria-live="polite" aria-relevant="additions">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  );
}

function ToastItem({ toast }: { toast: ToastRecord }) {
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (toast.duration === 0 || paused) return;
    const timer = window.setTimeout(() => dismissToast(toast.id), toast.duration);
    return () => window.clearTimeout(timer);
  }, [toast.id, toast.duration, paused]);

  function runAction(): void {
    dismissToast(toast.id);
    toast.action?.onClick();
  }

  return (
    <div
      className={`toast toast--${toast.tone}`}
      onClick={() => dismissToast(toast.id)}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="toast-copy">
        <span className="toast-message">{toast.message}</span>
        {toast.detail && <span className="toast-detail">{toast.detail}</span>}
      </div>
      {toast.action && (
        <Button
          variant="quiet"
          size="sm"
          className="toast-action"
          onClick={(event) => {
            event.stopPropagation();
            runAction();
          }}
        >
          {toast.action.label}
        </Button>
      )}
      <Button
        variant="icon"
        size="sm"
        className="toast-close"
        aria-label="Dismiss notification"
        title="Dismiss"
        onClick={(event) => {
          event.stopPropagation();
          dismissToast(toast.id);
        }}
      >
        <Icon name="close" size={0.8} />
      </Button>
    </div>
  );
}

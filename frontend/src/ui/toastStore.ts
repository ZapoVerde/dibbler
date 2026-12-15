/**
 * @file frontend/src/ui/toastStore.ts
 * @stamp 2026-11-16
 * @architectural-role Stateful Owner — the app-wide transient-notification queue
 * @description
 * The state half of the toast layer: a small module-level queue that `showToast` appends to and
 * `ToastHost` renders. It is deliberately React-free so a plain event handler or a non-component
 * helper can raise a toast, the same way `confirmDialog` is callable from anywhere. The queue caps
 * at three entries (the oldest falls off), and a repeat of the same message/detail/tone replaces
 * the existing entry instead of stacking duplicates — a double-click on Copy should not produce
 * two identical confirmations.
 *
 * The revision is a monotonic counter for `useSyncExternalStore`; the array reference also changes
 * on every mutation, which is the snapshot the host reads. Durations live here rather than in the
 * renderer so a caller can make one sticky with `duration: 0`.
 *
 * @api-declaration
 * showToast(options) — enqueue a toast; returns its id. Repeats replace in place.
 * dismissToast(id) — remove one toast (its close button or an action calls this).
 * subscribeToasts(listener) — subscribe to queue changes; returns the unsubscribe function.
 * getToastSnapshot() — the current queue, stable until the next mutation.
 * ToastTone, ToastAction, ToastOptions, ToastRecord — the public shapes.
 *
 * @contract
 *   assertions:
 *     purity:          impure (module-level queue)
 *     state_ownership: [the visible toast list and its id counter]
 *     external_io:     []
 */

export type ToastTone = 'info' | 'success' | 'danger';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  /** The one line that has to be read. */
  message: string;
  /** Optional supporting line under the message. */
  detail?: string;
  tone?: ToastTone;
  /** A single follow-up action, e.g. "Open calendar". Dismisses the toast after it runs. */
  action?: ToastAction;
  /** Milliseconds before auto-dismiss. 0 keeps it until closed. */
  duration?: number;
}

export interface ToastRecord extends ToastOptions {
  id: number;
  tone: ToastTone;
  duration: number;
}

const MAX_TOASTS = 3;
const DEFAULT_DURATION_MS = 5000;
/** An action needs enough time to be noticed and reached; five seconds is too short. */
const ACTION_DURATION_MS = 9000;

let nextId = 0;
let toasts: readonly ToastRecord[] = [];
const listeners = new Set<() => void>();

function publish(next: readonly ToastRecord[]): void {
  toasts = next;
  for (const listener of listeners) listener();
}

function sameContent(a: ToastRecord, b: ToastRecord): boolean {
  return a.message === b.message && a.detail === b.detail && a.tone === b.tone;
}

export function showToast(options: ToastOptions): number {
  const record: ToastRecord = {
    ...options,
    id: ++nextId,
    tone: options.tone ?? 'info',
    duration: options.duration ?? (options.action ? ACTION_DURATION_MS : DEFAULT_DURATION_MS),
  };

  const duplicateAt = toasts.findIndex((toast) => sameContent(toast, record));
  if (duplicateAt >= 0) {
    const next = toasts.slice();
    next[duplicateAt] = record;
    publish(next);
    return record.id;
  }

  publish([...toasts, record].slice(-MAX_TOASTS));
  return record.id;
}

export function dismissToast(id: number): void {
  if (!toasts.some((toast) => toast.id === id)) return;
  publish(toasts.filter((toast) => toast.id !== id));
}

export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getToastSnapshot(): readonly ToastRecord[] {
  return toasts;
}

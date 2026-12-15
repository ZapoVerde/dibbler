/**
 * @file frontend/src/lib/tabWork.ts
 * @stamp 2026-11-16
 * @architectural-role Stateful Owner — unsaved work attached to a tab
 * @description
 * A tiny registry the tab strip's close action and the LRU eviction rule consult before unmounting
 * a view. Views that hold an unsaved draft register `{dirty, saving}` under their tab id; the
 * registry deliberately stores no draft content and performs no IO. This is the minimum needed to
 * make tab close obey the same "discard?" contract as switching away inside the view.
 *
 * A tab can host more than one draft owner: Chat's composer registers its own work, and the Canvas
 * panel inside that same tab hosts a NoteEditor with a note draft. Entries are therefore keyed by
 * the registering source (a symbol the hook owns), and the tab is dirty when any source is dirty or
 * saving. A single shared slot meant the last hook to run decided the answer, so typing in the
 * composer could hide an unsaved canvas edit.
 *
 * The revision counter exists for `useSyncExternalStore`: the tab strip subscribes and redraws its
 * dirty marker when any source's state changes, without the registry depending on React.
 *
 * @api-declaration
 * setTabWork(tabId, source, work) — register or update one source's work for a tab.
 * clearTabWork(tabId, source) — remove that source's entry on unmount.
 * hasUnsavedTabWork(tabId) — true when any source on the tab is dirty or saving.
 * subscribeTabWork(listener) — subscribe to any registry change; returns the unsubscribe function.
 * tabWorkRevision() — a monotonic snapshot for useSyncExternalStore.
 * TabWork — the `{dirty, saving}` shape sources register.
 *
 * @contract
 *   assertions:
 *     purity:          impure (module-level registry)
 *     state_ownership: [the tabId -> (source -> work) map and its revision]
 *     external_io:     []
 */

export interface TabWork {
  dirty: boolean;
  saving: boolean;
}

/** The identity a registering hook uses, so two owners in one tab do not overwrite each other. */
export type TabWorkSource = symbol;

const workByTab = new Map<string, Map<TabWorkSource, TabWork>>();
const listeners = new Set<() => void>();
let revision = 0;

function notify(): void {
  revision += 1;
  for (const listener of listeners) listener();
}

export function setTabWork(tabId: string, source: TabWorkSource, work: TabWork): void {
  let sources = workByTab.get(tabId);
  if (!sources) {
    sources = new Map();
    workByTab.set(tabId, sources);
  }
  const previous = sources.get(source);
  if (previous && previous.dirty === work.dirty && previous.saving === work.saving) return;
  sources.set(source, work);
  notify();
}

export function clearTabWork(tabId: string, source: TabWorkSource): void {
  const sources = workByTab.get(tabId);
  if (!sources || !sources.delete(source)) return;
  if (sources.size === 0) workByTab.delete(tabId);
  notify();
}

export function hasUnsavedTabWork(tabId: string): boolean {
  const sources = workByTab.get(tabId);
  if (!sources) return false;
  for (const work of sources.values()) {
    if (work.dirty || work.saving) return true;
  }
  return false;
}

export function subscribeTabWork(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function tabWorkRevision(): number {
  return revision;
}

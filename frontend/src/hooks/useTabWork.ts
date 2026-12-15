/**
 * @file frontend/src/hooks/useTabWork.ts
 * @stamp 2026-11-16
 * @architectural-role IO Wrapper — publishes a view's unsaved-work state to the tab strip
 * @description
 * Registers `{dirty, saving}` for this tab id so useTabs.close can ask before unmounting, and
 * installs a beforeunload guard for browser navigation. It never owns the draft itself.
 *
 * Each hook instance registers under its own symbol. A tab can hold two independent owners (Chat's
 * composer and the Canvas note editor beside it), and the registry aggregates their state; a shared
 * slot meant whichever owner updated last erased the other's warning.
 *
 * @api-declaration useTabWork(tabId, dirty, saving) — register/cleanup and guard browser unload.
 * @contract
 *   assertions:
 *     purity:          impure (tab-work registry and DOM events)
 *     state_ownership: []
 *     external_io:     [tab-work registry, beforeunload]
 */

import { useEffect, useRef } from 'react';
import { clearTabWork, setTabWork } from '../lib/tabWork';

export function useTabWork(tabId: string | undefined, dirty: boolean, saving: boolean): void {
  const sourceRef = useRef<symbol | null>(null);
  if (sourceRef.current === null) sourceRef.current = Symbol('tab-work');

  // Mount/unmount owns the entry's lifetime. The update effect below keeps its value current, so a
  // dirty flip never clears and re-adds the entry (which would flash the tab clean for one render).
  useEffect(() => {
    if (!tabId) return;
    const source = sourceRef.current!;
    return () => clearTabWork(tabId, source);
  }, [tabId]);

  useEffect(() => {
    if (!tabId) return;
    setTabWork(tabId, sourceRef.current!, { dirty, saving });
  }, [tabId, dirty, saving]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirty && !saving) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty, saving]);
}

/**
 * @file frontend/src/hooks/useWorkbenchSelection.ts
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — owns the shell's selection ids, their refresh keys and the sidebar/reader/meta flags
 * @description
 * The navigation half of the app shell. The sidebar's browser and each singleton view's detail
 * pane are siblings rather than parent/child, so the selection they share — list id, note id,
 * — lives here, together with the refresh keys a detail view bumps after a mutation
 * so the sidebar knows to re-fetch. Each is selected by id, not name: two visible lists can
 * legitimately share a name once per-member sharing exists.
 *
 * Also here because they are app-level layout state rather than a view's: the sidebar collapse,
 * the reader-immersive flag (the tab strip and the reader header must hide in one React commit, or
 * foliate reflows twice after the position restore), the title-bar meta a package view may lift and
 * the rail-driven refresh key. Any tab switch ends immersive mode — that effect takes `activeTabId`
 * as its input so the hook never has to own the tab set itself.
 *
 * `viewMeta` and `railRefreshKey` are named for the seam rather than for the add-on that first
 * needed them. Both exist because a *package* supplies the view (`pluginViews.ts`): the view lifts
 * its status into the shared title bar, and its rail asks the view to re-read after a write. A
 * second package with a rail gets the same two pieces of state without a core edit.
 *
 * @api-declaration
 *   useWorkbenchSelection(activeTabId) — returns the selection ids, their refresh keys, the
 *     sidebarCollapsed / readerImmersive / viewMeta / railRefreshKey values, and the setters
 *     `App` passes down (the refresh-key setters keep the shell's existing `k + 1` bump arrows).
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state and one tab-change effect)
 *     state_ownership: [selectedListId, listsRefreshKey, selectedNoteId, notesRefreshKey, sidebarCollapsed, readerImmersive, viewMeta, railRefreshKey]
 *     external_io:     [window.innerWidth]
 */
import { useEffect, useState } from 'react';
import type { ViewTitleBarMeta } from '../lib/viewTitleBarMeta';

export function useWorkbenchSelection(activeTabId: string | null) {
  const [viewMeta, setViewMeta] = useState<ViewTitleBarMeta | null>(null);
  const [railRefreshKey, setRailRefreshKey] = useState(0);
  // Reading is the one surface that takes the whole window: the app tab strip is hidden while the
  // book reader has scrolled its own chrome away, so the page gets the space the chat tab gets by
  // owning its header. BooksView clears this whenever it is not the active tab.
  const [readerImmersive, setReaderImmersive] = useState(false);
  // Lifted out of Sidebar so TabStrip's mobile menu button (the "summoning arrow" that replaces
  // the always-on rail on narrow screens) can toggle the same state the rail's own header button
  // does — they're siblings under .app, not parent/child, the same reason list and note selection
  // is lifted above.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => window.innerWidth < 768);

  // Sidebar/view picker state for the singleton lists and notes tabs — lifted here because the
  // sidebar's browser and the tab's detail view are siblings, not parent/child. Each "X changed"
  // callback bumps the matching refresh key so the sidebar's browser (which owns its own fetch)
  // knows to re-fetch after a mutation the detail view made.
  // Selected by id, not name: two visible lists can legitimately share a name once per-member
  // sharing exists (your "Errands" and a workspace member's "Errands").
  //
  // Recipes used to be here too. It is no longer a master–detail pair at all: the Recipes view is a
  // board that opens each recipe in its own tab (`TabInstance.target`), so there is no second half
  // to keep in step and no selection for the host to carry.
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [listsRefreshKey, setListsRefreshKey] = useState(0);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [notesRefreshKey, setNotesRefreshKey] = useState(0);

  // Immersive reading is app-level state, not a view's, so the reader header and the app tab strip
  // hide in the same React commit. If they hid in two commits, foliate would reflow twice and the
  // second one lands after the position restore. Any tab switch ends the immersive mode.
  useEffect(() => {
    setReaderImmersive(false);
  }, [activeTabId]);

  return {
    viewMeta,
    setViewMeta,
    railRefreshKey,
    setRailRefreshKey,
    readerImmersive,
    setReaderImmersive,
    sidebarCollapsed,
    setSidebarCollapsed,
    selectedListId,
    setSelectedListId,
    listsRefreshKey,
    setListsRefreshKey,
    selectedNoteId,
    setSelectedNoteId,
    notesRefreshKey,
    setNotesRefreshKey,
  };
}

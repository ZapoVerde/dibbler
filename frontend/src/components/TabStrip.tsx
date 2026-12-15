/**
 * @file frontend/src/components/TabStrip.tsx
 * @stamp 2026-11-16
 * @architectural-role Stateful Owner — the browser-style tab strip and the app menu trigger
 * @description
 * Two jobs, one row: the open tabs, and the one door to every specialist view. The menu itself lives
 * in `AppMenu` — this file owns only whether it is open and where it is anchored, so the tab strip
 * stays about tabs.
 *
 * The trigger is the brand mark plus a chevron: without the chevron it read as a logo, and the menu
 * was undiscoverable. It is also the keyboard entry point — Enter/Space/ArrowDown opens the menu and
 * focus moves into it (AppMenu takes over from there).
 *
 * The strip is a stacking context; that is deliberate for the *bar*, but it meant a menu opened from
 * it could never paint above a slide-over side panel at --z-drawer. It therefore sits at
 * --z-popover — chrome that owns a menu has to outrank every surface the menu can overlap (see the
 * ladder in theme/tokens.css).
 *
 * A readout on the right reports the one thing the strip does on its own: when opening a tab pushes
 * past the cap, useTabs closes the least-recently-used idle tab and hands it here as `autoClosed`,
 * so the person gets a 10-second Undo instead of a silent disappearance.
 *
 * A small amber dot marks a tab whose view has registered unsaved work (lib/tabWork.ts): a note
 * draft, an unsent chat message, an edited prompt stack. The strip subscribes to the registry's
 * revision, so the dot clears without the owning view having to tell the strip anything.
 *
 * @api-declaration
 *   TabStrip — props: tabs, activeId, onSelect, onClose, onNew, onSummon, onChangeKey?,
 *   activeType? (which view the menu should mark as current), autoClosed?, onUndoAutoClose?,
 *   onDismissAutoClose?.
 *
 * @contract
 *   assertions:
 *     purity:          impure (open state, DOM listeners in AppMenu)
 *     state_ownership: [whether the app menu is open]
 *     external_io:     []
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { AutoClosedTab, SummonableType, TabInstance } from '../hooks/useTabs';
import type { PluginMenuItem } from '../lib/viewRegistry';
import { hasUnsavedTabWork, subscribeTabWork, tabWorkRevision } from '../lib/tabWork';
import { Button, Icon, confirmDialog } from '../ui';
import AppMenu from './AppMenu';

interface TabStripProps {
  tabs: TabInstance[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
  /** Opens (or focuses) one of the specialist views from the app menu. */
  onSummon: (type: SummonableType) => void;
  /** Omitted entirely under Cloudflare Access SSO — there's no key to change. */
  onChangeKey?: () => void;
  /** The active tab's type, so the menu can open and mark the view you are already in. */
  activeType?: TabInstance['type'];
  /** The tab the last open action evicted to stay under the cap, if any. */
  autoClosed?: AutoClosedTab | null;
  onUndoAutoClose?: () => void;
  onDismissAutoClose?: () => void;
  /** Enabled add-ons that contribute a view, threaded to the menu so its add-on section matches
   *  what this deployment actually installed. */
  plugins: readonly PluginMenuItem[];
}

// How long the "Closed X — Undo" notice stays before it fades out on its own. Long enough to
// notice and reach for it, short enough not to become permanent chrome.
const NOTICE_TIMEOUT_MS = 10_000;

export default function TabStrip({
  tabs,
  activeId,
  onSelect,
  onClose,
  onNew,
  onSummon,
  onChangeKey,
  activeType,
  autoClosed,
  onUndoAutoClose,
  onDismissAutoClose,
  plugins,
}: TabStripProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // The dirty marker reads the registry live; subscribing to its revision is what redraws the
  // strip when a view registers or clears a draft.
  useSyncExternalStore(subscribeTabWork, tabWorkRevision);

  // The notice is a courtesy, not a modal: it times out by itself. Keyed on the eviction, not the
  // callback, so a parent re-render doesn't keep restarting the clock.
  useEffect(() => {
    if (!autoClosed) return;
    const timer = window.setTimeout(() => onDismissAutoClose?.(), NOTICE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [autoClosed]);

  function closeTab(id: string, title: string) {
    // A tab with a registered draft or in-flight save keeps the plain "are you sure" question; a
    // tab with nothing riding on it just closes, the way a browser tab does. Asking every time
    // trained people to dismiss the question without reading it.
    if (hasUnsavedTabWork(id)) {
      void confirmDialog({
        title: `Close “${title}”?`,
        body: 'This tab has unsaved changes. They go with it.',
        confirmLabel: 'Close anyway',
        danger: true,
      }).then((ok) => {
        if (ok) onClose(id);
      });
      return;
    }
    onClose(id);
  }

  return (
    <header className="tab-bar">
      <div className="brand-menu">
        <button
          ref={triggerRef}
          type="button"
          className="brand-mark"
          title="Dibbler menu"
          aria-label="Open Dibbler menu"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? 'app-menu' : undefined}
          onClick={() => setMenuOpen((open) => !open)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setMenuOpen(true);
            }
          }}
        >
          <img className="brand-mark-icon" src="/assets/dibbler.svg" alt="" aria-hidden="true" draggable={false} />
          <Icon name="chevronRight" size={0.7} className="brand-mark-chevron" />
        </button>
        {menuOpen && (
          <AppMenu
            activeType={activeType}
            onSelect={onSummon}
            onClose={() => setMenuOpen(false)}
            triggerRef={triggerRef}
            plugins={plugins}
          />
        )}
      </div>
      {/* Extensions has no glyph of its own in the bar: it is a row in the app menu under System,
          alongside the rest of the destinations. One entry point, and the menu stays the complete
          inventory. */}
      <nav aria-label="Open tabs">
        {tabs.map((tab) => {
          const dirty = hasUnsavedTabWork(tab.id);
          return (
            <div key={tab.id} className={`tab${tab.id === activeId ? ' active' : ''}`}>
              <button
                type="button"
                className="tab-open"
                onClick={() => onSelect(tab.id)}
                aria-current={tab.id === activeId ? 'page' : undefined}
                aria-label={dirty ? `${tab.title} — unsaved changes` : undefined}
              >
                <span className="tab-label">{tab.title}</span>
                {dirty && <span className="tab-dirty-dot" aria-hidden="true" />}
              </button>
              {/* A real button, not a span: it used to be unreachable by keyboard and invalid HTML
                  (interactive element nested in a button). */}
              <button type="button" className="tab-close" title="Close tab" aria-label={`Close ${tab.title}`} onClick={() => closeTab(tab.id, tab.title)}>
                <Icon name="close" size={0.8} />
              </button>
            </div>
          );
        })}
        <Button variant="icon" className="tab-new" title="New tab" aria-label="New tab" onClick={onNew}>
          +
        </Button>
      </nav>
      {autoClosed && (
        <div className="tab-notice" role="status">
          <span className="tab-notice-text" title={autoClosed.tab.title}>
            Closed “{autoClosed.tab.title}”
          </span>
          <button type="button" className="tab-notice-undo" onClick={onUndoAutoClose}>
            Undo
          </button>
        </div>
      )}
      {onChangeKey && (
        <button className="change-key" onClick={onChangeKey}>
          change key
        </button>
      )}
    </header>
  );
}

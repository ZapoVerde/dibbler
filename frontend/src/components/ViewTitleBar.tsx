/**
 * @file frontend/src/components/ViewTitleBar.tsx
 * @stamp 2026-11-05
 * @architectural-role Pure Presentation — the row that names the active view
 * @description
 * This was mobile-only: on desktop the only title for a Lists/Calendar/Settings tab was the tab
 * strip's label, which is truncated at 12rem and reads as navigation, not as "where am I". The
 * result was the app never telling you what you were looking at — the biggest single contributor
 * to the "low clarity" feeling.
 *
 * It now renders at every width, and the rail toggle inside it is mobile-only (`mobile-only`):
 * on desktop the rail has its own header toggle and this row is purely the title. Chat keeps its
 * own header (which already carries the title plus Archive/Canvas/settings actions), so this never
 * doubles up there — see App.tsx.
 *
 * @api-declaration
 *   ViewTitleBar — props: title, meta?, sidebarCollapsed, onToggleSidebar, hasSidebar.
 *   ViewTitleBarMeta — the optional portal/updated/status trio (currently only School).
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import { Button, Icon } from '../ui';
import type { ViewTitleBarMeta } from '../lib/viewTitleBarMeta';
import './ViewTitleBar.css';

/** Re-exported so existing importers keep working; the shape itself lives in `lib/` because a
 *  package needs to name it too (see lib/viewTitleBarMeta.ts). */
export type { ViewTitleBarMeta };

interface ViewTitleBarProps {
  title: string;
  /** Optional tiny meta beside the title. `portal` disappears first on narrow screens, then
   *  `updated`; the status pill is always kept. */
  meta?: ViewTitleBarMeta;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  /** False for views with no sidebar browser — the opener is omitted rather than pointing at an
   *  empty rail. */
  hasSidebar: boolean;
}

export default function ViewTitleBar({ title, meta, sidebarCollapsed, onToggleSidebar, hasSidebar }: ViewTitleBarProps) {
  return (
    <header className="view-titlebar">
      {hasSidebar && (
        <Button
          variant="icon"
          className="sidebar-summon mobile-only"
          title={sidebarCollapsed ? 'Open menu' : 'Close menu'}
          aria-label={sidebarCollapsed ? 'Open sidebar' : 'Close sidebar'}
          onClick={onToggleSidebar}
        >
          <Icon name={sidebarCollapsed ? 'menu' : 'chevronLeft'} size={1} />
        </Button>
      )}
      <h1 className="view-titlebar-title" title={title}>
        {title}
      </h1>
      {meta && (
        <span className="view-titlebar-meta">
          <span className="view-titlebar-portal">{meta.portal}</span>
          <span className="view-titlebar-updated">{meta.updated}</span>
        </span>
      )}
      {meta && (
        <span className={`view-titlebar-status view-titlebar-status--${meta.status.tone}`}>
          {meta.status.label}
        </span>
      )}
    </header>
  );
}

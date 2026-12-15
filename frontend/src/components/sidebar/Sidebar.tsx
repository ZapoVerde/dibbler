/**
 * @file frontend/src/components/sidebar/Sidebar.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the sidebar shell that renders the browser for the active tab type
 * @description
 * The app-wide left rail. It is only the shell: a header carrying the active view's title and a
 * collapse toggle, and below it exactly one browser chosen by the active tab's type — ChatBrowser,
 * ListsBrowser, NotesBrowser, or the panel a package supplies through `pluginRail(type)`.
 *
 * That last case is the seam. Most browsers are core because they browse core data; School's rail
 * is two buttons that write to `/v1/seqta`, so it lives in `plugins-ext/seqta/ui` and the app only
 * decides where to put it. The frame here — width, collapse, header — is still shared.
 *
 * It deliberately loads nothing and keeps no state. Each browser owns its own loading, refresh
 * key, and selection callbacks; this file only forwards the props the active one needs. Views
 * with no contextual browser (Meal Plans, Calendar, Documents, Prompt Stacks, Settings, the blank
 * picker) get no rail at all rather than an empty column or an opener pointing at nothing — see
 * hasSidebarContent.
 *
 * The one non-obvious shaping is presentational: a rail whose rows are the thing being scanned
 * fits its longest row, while every other tab shares the fixed width in Sidebar.css.
 *
 * @api-declaration
 *   hasSidebarContent(type) — pure predicate: true when the tab type has a contextual browser.
 *   SidebarProps — apiKey, activeType, collapsed, onToggleCollapsed, onOpenChat, plus the
 *     selection/refresh props the lists and notes browsers consume, and onRailChanged (forwarded to
 *     a package rail as `onChanged`).
 *   Sidebar (default) — renders the rail, or null when hasSidebarContent is false.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { TabType } from '../../hooks/useTabs';
import { Button, Icon } from '../../ui';
import { pluginRail } from '../../lib/pluginViews';
import { disabledOwnerOf, viewMeta, type PluginMenuItem } from '../../lib/viewRegistry';
import ChatBrowser from './ChatBrowser';
import ListsBrowser from './ListsBrowser';
import NotesBrowser from './NotesBrowser';
import './Sidebar.css';

interface SidebarProps {
  apiKey: string | null;
  activeType: TabType | undefined;
  /** The catalogue, so a rail belonging to a disabled add-on is not drawn. Required, matching every
   *  other menu consumer: a default would make "the caller forgot" look like "core only". */
  plugins: readonly PluginMenuItem[];
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onOpenChat: (chatId: string, title?: string) => void;

  selectedListId: string | null;
  onSelectList: (listId: string) => void;
  onDeselectList: () => void;
  listsRefreshKey: number;

  selectedNoteId: string | null;
  onSelectNote: (id: string) => void;
  onDeselectNote: () => void;
  notesRefreshKey: number;

  /** Bumps the active view's reload key after a rail-triggered refresh/disconnect. */
  onRailChanged?: () => void;
}

const TITLES: Partial<Record<TabType, string>> = {
  chat: 'History',
  lists: 'Lists',
  notes: 'Notes',
};

/** True when the active view has a contextual panel to put in the left rail — a core browser, or a
 *  panel a package supplies through `pluginRail`. Views that are already one browsable structure
 *  (Meal Plans, Calendar, Documents, Prompt Stacks, Settings, the blank picker) have none, so their
 *  rail is hidden entirely — no empty column, no opener pointing at nothing.
 *
 * A disabled add-on's rail is hidden too. Its panel is in the bundle either way (the registry is
 * static), but its buttons write to routes that are not mounted, so drawing it would offer a person
 * two actions that answer 404. `disabledOwnerOf` is the same question the view asks, so the two
 * cannot disagree. */
export function hasSidebarContent(
  type: TabType | undefined,
  plugins: readonly PluginMenuItem[],
): boolean {
  if (!type) return false;
  if (disabledOwnerOf(type, plugins)) return false;
  return Boolean(TITLES[type] ?? pluginRail(type));
}

// App-wide left rail. Its content is contextual to the active tab's type — a folder/history
// browser for chat, a name picker for lists/notes/recipes, a package's panel for a package view —
// and absent for the other view types (see hasSidebarContent above).
export default function Sidebar({ collapsed, onToggleCollapsed, ...props }: SidebarProps) {
  // A core browser names its own rail; a package rail takes the view's name, so the header reads
  // "School" because the destination is called School, not because this file knows about it.
  // `viewMeta` takes a plain string, unlike `viewLabel`, because the rail's title may be asked for a
  // type that is not summonable (blank is the one that exists). The rail is only drawn for a type
  // this file knows or a package claims, so that widening is not a hole.
  const title =
    props.activeType && !disabledOwnerOf(props.activeType, props.plugins)
      ? (TITLES[props.activeType] ??
        (pluginRail(props.activeType) ? viewMeta(props.activeType).label : undefined))
      : undefined;
  // Nothing to browse for this view: render no rail at all rather than an empty one.
  if (!title) return null;

  return (
    <div className={`sidebar${collapsed ? ' collapsed' : ''}`}>
      <div className="sidebar-header">
        {!collapsed && <span className="sidebar-title">{title ?? ''}</span>}
        <Button
          variant="icon"
          className="sidebar-toggle"
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          onClick={onToggleCollapsed}
        >
          <Icon name={collapsed ? 'chevronRight' : 'chevronLeft'} size={0.95} />
        </Button>
      </div>
      {!collapsed && title && (
        <div className="sidebar-content">
          {props.activeType === 'chat' && <ChatBrowser apiKey={props.apiKey} onOpenChat={props.onOpenChat} />}
          {props.activeType === 'lists' && (
            <ListsBrowser
              apiKey={props.apiKey}
              selectedListId={props.selectedListId}
              onSelect={props.onSelectList}
              onDeselect={props.onDeselectList}
              refreshKey={props.listsRefreshKey}
            />
          )}
          {props.activeType === 'notes' && (
            <NotesBrowser
              apiKey={props.apiKey}
              selectedNoteId={props.selectedNoteId}
              onSelect={props.onSelectNote}
              onDeselect={props.onDeselectNote}
              refreshKey={props.notesRefreshKey}
            />
          )}
          {/* A package's own rail. This is deliberately one branch rather than one per add-on: the
              registry already answered "does this view have a package rail", so the only thing left
              to do is render it. School's two buttons write to /v1/seqta, which is why they are not
              core chrome. */}
          {(() => {
            const Rail = props.activeType ? pluginRail(props.activeType) : undefined;
            if (!Rail) return null;
            return <Rail apiKey={props.apiKey} onChanged={props.onRailChanged} />;
          })()}
        </div>
      )}
    </div>
  );
}

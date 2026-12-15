/**
 * @file frontend/src/components/HomePanel.tsx
 * @stamp 2026-11-05
 * @architectural-role Orchestrator — the landing dashboard shared by a blank tab and an empty chat
 * @description
 * The app had no home. Its landing screen was an *empty chat*, and the dashboard pieces (today's
 * agenda, today's checklists, pinned notes) were rendered from inside ChatView, so they vanished the
 * moment a conversation had a message. Meanwhile the one component that was meant to be the home —
 * TypePicker, with the view launcher — only rendered on a legacy 'blank' tab that nothing creates
 * anymore, which also stranded the Shopping view with no entry point at all.
 *
 * This is that home, in one place: the day's context, then a launcher for every specialist view. A
 * blank tab renders it standalone; an empty chat renders it above the composer (see ChatView's
 * `chat-empty-landing`). Both are the same component, so they cannot drift the way the three label
 * lists did.
 *
 * Deliberately not the router: picking a view is a callback, and the caller decides whether that
 * means "summon a tab" (blank tab) or "open a tab" (chat). No state lives here.
 *
 * @api-declaration
 *   HomePanel — props: apiKey, onPick(type), compact?
 *
 * @contract
 *   assertions:
 *     purity:          impure (renders children that fetch their own data)
 *     state_ownership: []
 *     external_io:     []
 */
import type { SummonableType } from '../hooks/useTabs';
import { Icon } from '../ui';
import { menuGroups, type PluginMenuItem } from '../lib/viewRegistry';
import TodayAgenda from './TodayAgenda';
import DailyChecklists from './DailyChecklists';
import PinnedNotesDrawer from './PinnedNotesDrawer';
import './HomePanel.css';

type PickableType = 'chat' | SummonableType;

interface HomePanelProps {
  apiKey: string | null;
  onPick: (type: PickableType) => void;
  /** Inside an empty chat the launcher is a quiet grid under the deck rather than the main event. */
  compact?: boolean;
  /** Omit the "New chat" tile — an empty chat does not need to be told how to start another. */
  hideChat?: boolean;
  /** Enabled add-ons that contribute a view, so the launcher matches the menu. Defaults to none:
   *  a caller without the catalogue shows the platform destinations rather than waiting. */
  plugins: readonly PluginMenuItem[];
}

export default function HomePanel({
  apiKey,
  onPick,
  compact = false,
  hideChat = false,
  plugins,
}: HomePanelProps) {
  const groups = menuGroups(plugins);
  return (
    <div className={`home-panel${compact ? ' home-panel--compact' : ''}`}>
      <div className="home-deck">
        <TodayAgenda apiKey={apiKey} />
        <DailyChecklists apiKey={apiKey} onManage={() => onPick('checklists')} />
        <PinnedNotesDrawer apiKey={apiKey} />
      </div>

      <div className="home-launcher">
        {!compact && <p className="home-launcher-title">Where to?</p>}
        <div className="home-launcher-groups">
          {!hideChat && (
            <div className="home-launcher-group">
              <button type="button" className="home-launcher-item home-launcher-item--primary" onClick={() => onPick('chat')}>
                <Icon name="chat" />
                <span>New chat</span>
              </button>
            </div>
          )}
          {groups.map((group) => (
            <div className="home-launcher-group" key={group.key}>
              {/* The menu is the map; this is a shortcut. On the landing deck the group headings
                  would add five more lines for no navigational gain, so compact mode drops them and
                  lets every destination flow into one wrapping row (see HomePanel.css). */}
              {!compact && (
                <span className="home-launcher-heading">
                  <Icon name={group.icon} size={0.85} />
                  {group.heading}
                </span>
              )}
              <div className="home-launcher-items">
                {group.items.map((item) => (
                  <button
                    key={item.type}
                    type="button"
                    className="home-launcher-item"
                    onClick={() => onPick(item.type)}
                  >
                    <Icon name={item.icon} />
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * @file frontend/src/hooks/useTabs.ts
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — owns the open-tab set and its localStorage persistence
 * @description
 * The state half of the tab strip: which tabs are open, in what order, which one is active, and
 * which tab (if any) the last open action evicted so the strip can offer Undo. State is hydrated
 * once from `localStorage` under the `bb_tabs` key, and the tab list plus active id are written back
 * whenever they change; `autoClosed` is transient and deliberately never persisted.
 *
 * The rules that decide what the tab set should become — creating a chat landing tab, migrating
 * legacy persisted types, claiming a landing tab, the one-conversation-at-a-time rule, and LRU
 * eviction at the cap — live in `tabModel.ts` as pure functions. This module only applies them
 * inside its state updater. It performs no reasoning of its own and reads no storage other than
 * `bb_tabs`.
 *
 * @api-declaration
 *   useTabs() — the tab strip state and its actions: openBlank, summon, openChat, updateTab,
 *     close, focus, undoAutoClosed, dismissAutoClosed. `summon(type, opts?)` takes an optional
 *     `target` (the record a view should show) and `title`, so a view can be open once per record.
 *   MAX_TABS — re-exported from tabModel; the cap on open tabs.
 *   TabType, SummonableType, TabInstance, AutoClosedTab, HabitsSection — the tab vocabulary other
 *     modules import. Re-exporting MAX_TABS and the types keeps existing importers unchanged.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state plus localStorage hydration and writes)
 *     state_ownership: [the open-tab set (tabs, activeTabId, autoClosed) and its persistence under the 'bb_tabs' key]
 *     external_io:     [localStorage]
 */
import { useEffect, useState } from 'react';
import { viewLabel } from '../lib/viewRegistry';
import type { BooksSection } from '../lib/booksSections';
import {
  applySummonPlan,
  evictOldest,
  isChatPage,
  isClaimable,
  keepOnlyChatPage,
  migrateLegacyTabs,
  newChatTab,
  planSummon,
  touch,
} from './tabModel';

export { MAX_TABS } from './tabModel';

/** A section key of the Habits view (owned by the goals package's UI, not core). Kept as a
 *  string alias so the tab vocabulary compiles without importing a package. */
export type HabitsSection = string;

export type TabType = 'blank' | 'chat' | 'lists' | 'shopping' | 'recipes' | 'mealplan' | 'notes' | 'habits' | 'checklists' | 'calendar' | 'timeline' | 'documents' | 'books' | 'book' | 'promptstacks' | 'email' | 'vision' | 'irc' | 'seqta' | 'transit' | 'records' | 'manga' | 'us-expat-tax' | 'usage' | 'extensions' | 'settings';
export type SummonableType = Exclude<TabType, 'blank' | 'chat'>;

export interface TabInstance {
  id: string;
  type: TabType;
  /** Only meaningful for type 'chat'. Undefined = a fresh chat not yet created server-side. */
  chatId?: string;
  /** Which internal tab the Habits and Goals workspace should open on. */
  section?: HabitsSection;
  /** Which internal tab the Books workspace should open on. */
  booksSection?: BooksSection;
  /**
   * Which record a view that can be open more than once is showing — a recipe id, say. Its meaning
   * is the view's own; the tab store only compares it. Absent means "this view's landing page",
   * which is also what every tab persisted before targets existed means.
   */
  target?: string;
  title: string;
  /** Epoch ms when this tab was last opened or focused. Drives the least-recently-used eviction. */
  lastUsedAt: number;
}

/** The tab the last open action had to close to respect the cap, kept so the strip can offer Undo. */
export interface AutoClosedTab {
  tab: TabInstance;
  /** Its position in the strip, so Undo puts it back where it was. */
  index: number;
}

const STORAGE_KEY = 'bb_tabs';

interface TabsState {
  tabs: TabInstance[];
  activeTabId: string | null;
  /** Only the most recent eviction is undoable; a later open replaces it. */
  autoClosed: AutoClosedTab | null;
}

function loadInitial(): TabsState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TabsState>;
      if (Array.isArray(parsed.tabs) && parsed.tabs.length > 0) {
        // Tabs persisted before LRU tracking have no timestamp. 0 means "oldest", and the index
        // tie-break below makes the earliest one the first to go — which is its creation order.
        const tabs = migrateLegacyTabs(parsed.tabs).map((t) => ({
          ...t,
          lastUsedAt: typeof t.lastUsedAt === 'number' ? t.lastUsedAt : 0,
        }));
        // A persisted activeTabId that no longer exists falls back to the first tab. This used to
        // prefer a School tab specifically, which was a fact about one workspace's workflow baked
        // into core — core cannot know which add-on a given install treats as its home. First tab
        // is the generic answer, and the person can pin what they want.
        const activeTabId = tabs.some((t) => t.id === parsed.activeTabId)
          ? (parsed.activeTabId as string)
          : tabs[0]!.id;
        // One conversation at a time also has to hold for state persisted before that rule existed:
        // keep the active chat page if there is one, otherwise the first, and drop the rest.
        const chatPages = tabs.filter(isChatPage);
        const keep = chatPages.find((t) => t.id === activeTabId) ?? chatPages[0];
        return { tabs: keepOnlyChatPage(tabs, keep?.id ?? null), activeTabId, autoClosed: null };
      }
    }
  } catch {
    // malformed/missing storage — fall through to a fresh chat tab
  }
  const tab = newChatTab();
  return { tabs: [tab], activeTabId: tab.id, autoClosed: null };
}

// Owns the browser-style tab strip: which tabs are open, in what order, and which is active.
// Persisted to localStorage so a reload doesn't scatter open conversations.
export function useTabs() {
  const [state, setState] = useState<TabsState>(loadInitial);

  // `autoClosed` is transient UI state, not something to resurrect after a reload.
  useEffect(() => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ tabs: state.tabs, activeTabId: state.activeTabId })
    );
  }, [state.tabs, state.activeTabId]);

  function focus(id: string) {
    const now = Date.now();
    setState((s) =>
      s.tabs.some((t) => t.id === id)
        ? { ...s, activeTabId: id, tabs: s.tabs.map((t) => (t.id === id ? touch(t, now) : t)) }
        : s
    );
  }

  // Chat-first default (principle 5): a new tab drops straight into an empty chat, no picker in
  // the way. Specialist views are still one click away via summon() below. Opening a new chat
  // closes any conversation already open — there's only ever one chat tab.
  function openBlank() {
    const now = Date.now();
    setState((s) => {
      const tab = newChatTab(now);
      const { tabs, autoClosed } = evictOldest(
        [...keepOnlyChatPage(s.tabs, null), tab],
        [tab.id, s.activeTabId]
      );
      return { tabs, activeTabId: tab.id, autoClosed };
    });
  }

  /** Opens a view, or focuses the tab already showing it.
   *
   *  Without a target this is the singleton behaviour every view has had: focus the one tab of
   *  this type, else claim the active landing tab in place, else open a new one. With a target it
   *  is that same rule keyed on (type, target) instead of type alone, so a view can be open once
   *  per record — "Chicken Parmigiana in one tab, Pad Thai in another". `title` labels the tab;
   *  a caller opening a record passes the record's name.
   *
   *  The decision itself lives in tabModel.summonTabs so it is testable in Node; this is only the
   *  state updater around it. */
  function summon(type: SummonableType, opts?: { target?: string; title?: string }) {
    const now = Date.now();
    setState((s) => {
      const plan = planSummon(s.tabs, s.activeTabId, type, opts?.target, opts?.title ?? viewLabel(type), now);
      const next = applySummonPlan(s.tabs, plan, now);
      if (plan.kind !== 'open') {
        return { ...s, tabs: next, activeTabId: plan.kind === 'focus' ? plan.tabId : plan.tab.id, autoClosed: null };
      }
      // Only a brand-new tab can push the strip past the cap.
      const { tabs, autoClosed } = evictOldest(next, [plan.tab.id, s.activeTabId]);
      return { tabs, activeTabId: plan.tab.id, autoClosed };
    });
  }

  /** Opens a chat tab, closing any other conversation — only one chat stays open at a time.
   *  With no chatId, always starts a fresh (not-yet-created) chat. With a chatId, focuses that
   *  chat if it's already open, else opens/claims one for it. */
  function openChat(chatId?: string, title?: string) {
    const now = Date.now();
    setState((s) => {
      if (chatId) {
        const existing = s.tabs.find((t) => t.type === 'chat' && t.chatId === chatId);
        if (existing) {
          return {
            ...s,
            activeTabId: existing.id,
            tabs: keepOnlyChatPage(s.tabs, existing.id).map((t) =>
              t.id === existing.id ? touch(t, now) : t
            ),
          };
        }
      }
      const active = s.tabs.find((t) => t.id === s.activeTabId);
      const label = title ?? 'New chat';
      if (isClaimable(active)) {
        return {
          ...s,
          autoClosed: null,
          tabs: keepOnlyChatPage(s.tabs, active!.id).map((t) =>
            t.id === active!.id
              ? { ...t, type: 'chat' as const, chatId, title: label, lastUsedAt: now }
              : t
          ),
          activeTabId: active!.id,
        };
      }
      const tab: TabInstance = {
        id: crypto.randomUUID(),
        type: 'chat',
        chatId,
        title: label,
        lastUsedAt: now,
      };
      const { tabs, autoClosed } = evictOldest(
        [...keepOnlyChatPage(s.tabs, null), tab],
        [tab.id, s.activeTabId]
      );
      return { tabs, activeTabId: tab.id, autoClosed };
    });
  }

  /** Learns a chat tab's real id/title once a fresh chat is lazily created, or a title changes. */
  function updateTab(
    id: string,
    patch: Partial<Pick<TabInstance, 'chatId' | 'title' | 'section' | 'booksSection' | 'target'>>,
  ) {
    setState((s) => ({ ...s, tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
  }

  function close(id: string) {
    setState((s) => {
      const idx = s.tabs.findIndex((t) => t.id === id);
      if (idx === -1) return s;
      const tabs = s.tabs.filter((t) => t.id !== id);
      if (s.activeTabId !== id) return { ...s, tabs };
      const neighbor = tabs[idx - 1] ?? tabs[idx] ?? null;
      return { ...s, tabs, activeTabId: neighbor?.id ?? null };
    });
  }

  /** Puts the tab the last open action evicted back where it was and focuses it. Undo deliberately
   *  ignores the cap: it is the escape hatch for an eviction the person did not want. */
  function undoAutoClosed() {
    const now = Date.now();
    setState((s) => {
      if (!s.autoClosed) return s;
      const { tab, index } = s.autoClosed;
      if (s.tabs.some((t) => t.id === tab.id)) return { ...s, autoClosed: null };
      const tabs = [...s.tabs];
      tabs.splice(Math.min(index, tabs.length), 0, touch(tab, now));
      return { tabs, activeTabId: tab.id, autoClosed: null };
    });
  }

  function dismissAutoClosed() {
    setState((s) => (s.autoClosed ? { ...s, autoClosed: null } : s));
  }

  return {
    tabs: state.tabs,
    activeTabId: state.activeTabId,
    autoClosed: state.autoClosed,
    openBlank,
    summon,
    openChat,
    updateTab,
    close,
    focus,
    undoAutoClosed,
    dismissAutoClosed,
  };
}

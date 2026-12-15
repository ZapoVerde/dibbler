/**
 * @file frontend/src/hooks/tabModel.ts
 * @stamp 2026-11-09
 * @architectural-role Pure Function — the tab algebra that decides what the open-tab set should be
 * @description
 * The derivation half of the tab strip. Every function here takes the current tabs (and whatever
 * else the caller knows) and returns the tabs that should replace them: creating a chat landing tab,
 * touching a tab's last-used time, migrating persisted legacy tab types, deciding which tab an open
 * action may claim in place, applying the one-conversation-at-a-time rule, and evicting the
 * least-recently-used idle tab at the cap.
 *
 * It deliberately owns nothing: no React state, no localStorage, no module-level mutable memory.
 * `useTabs.ts` is the sole owner of the open-tab set and its persistence, and calls these functions
 * from inside its state updater. Keeping the algebra separate is what lets the owner stay a single
 * file that reads as "hydrate, persist, and expose actions" rather than a mix of state and rules.
 *
 * The one observation outside the arguments is evictOldest's read-only `hasUnsavedTabWork` lookup —
 * eviction must never close a tab with a draft, so the registry is an input to the decision even
 * though it is not a parameter. The function never writes it.
 *
 * @api-declaration
 *   MAX_TABS — the cap on open tabs before LRU eviction is considered.
 *   newChatTab(now?) — a fresh chat landing tab (id, title, lastUsedAt).
 *   touch(tab, now) — the same tab with lastUsedAt set to `now` (re-exported from tabIdentity).
 *   migrateLegacyTabs(tabs) — folds persisted retired tab types into their current views, deduping
 *     the singletons; returns a new array and leaves non-legacy tabs untouched.
 *   findViewTab(tabs, type, target) — the tab showing that (type, target), or undefined.
 *   isClaimable(tab) — true for a legacy blank tab or a chat tab with no chatId yet.
 *   isChatPage(tab) — true for a chat or legacy blank tab.
 *   keepOnlyChatPage(tabs, keepId) — drops every chat page except `keepId` (or all when null).
 *   evictOldest(tabs, keepIds) — takes the strip back to MAX_TABS by closing the least-recently-used
 *     tab that is neither kept nor holding unsaved work; never closes when nothing is eligible.
 *
 * Tab *identity* — and the open-or-focus decision that depends on it — lives in `lib/tabIdentity.ts`
 * and is re-exported here, because that module imports nothing and so the rule can be exercised by a
 * plain Node script. This file is the algebra that applies a decision, and it has to read the
 * unsaved-work registry to do so.
 *
 * @contract
 *   assertions:
 *     purity:          pure (no writes; observes the read-only tab-work registry, and newChatTab's clock/id are injected inputs)
 *     state_ownership: []
 *     external_io:     []
 */
import type { HabitsSection } from './useTabs';
import type { BooksSection } from '../lib/booksSections';
import { hasUnsavedTabWork } from '../lib/tabWork';
import type { AutoClosedTab, TabInstance } from './useTabs';
import {
  applySummonPlan,
  findViewTab,
  isChatPage,
  isClaimable,
  keepOnlyChatPage,
  planSummon,
  touch,
} from '../lib/tabIdentity';

export { applySummonPlan, findViewTab, isChatPage, isClaimable, keepOnlyChatPage, planSummon, touch };
export type { SummonPlan } from '../lib/tabIdentity';

// Four open tabs is fine; the fifth open action closes the least-recently-used idle one. Every open
// tab stays mounted (see App.tsx), so a cap is the only thing stopping specialist views piling up.
// A tab that registers unsaved work (lib/tabWork) is never evicted — the strip grows past the cap
// instead, because losing a draft is worse than a crowded row.
export const MAX_TABS = 4;

export function newChatTab(now = Date.now()): TabInstance {
  return { id: crypto.randomUUID(), type: 'chat', title: 'New chat', lastUsedAt: now };
}

// Older builds exposed Settings' sections as their own top-level tabs. Fold any persisted instance
// back into one Settings tab (where the sections are now in-page tabs) instead of leaving a dead
// tab type in localStorage.
const RETIRED_SETTINGS_TABS = new Set(['connections', 'memory', 'integrations']);

// Quotes, Goals and Postmortem used to be top-level tabs. They are now internal sections of one
// Habits and Goals workspace; a persisted old tab is folded into that workspace with the matching
// section preselected.
const LEGACY_HABITS_TABS: Record<string, HabitsSection> = {
  quotes: 'quotes',
  goals: 'goals',
  postmortem: 'postmortem',
};

// Checklists used to be the fifth section of that workspace. It is now its own top-level page
// (it belongs with the rest of the scheduled day, not with the reflection tools), so a persisted
// habits tab left on that section is promoted to the standalone view instead of silently reopening
// on Urge with no checklists in sight.
function isLegacyChecklistSection(tab: TabInstance): boolean {
  return tab.type === 'habits' && (tab as { section?: string }).section === 'checklists';
}

export function migrateLegacyTabs(tabs: TabInstance[]): TabInstance[] {
  const out: TabInstance[] = [];
  let sawSchool = false;
  let sawSettings = false;
  let sawHabits = false;
  let sawChecklists = false;
  let sawBooks = false;
  for (const tab of tabs) {
    // Book and IRC used to be standalone tabs. They are now internal sections of Books, so a
    // persisted instance folds into (or is dropped in favour of) the one Books tab.
    const legacyBooksSection: BooksSection | undefined =
      tab.type === 'book' ? 'book' : tab.type === 'irc' ? 'irc' : undefined;
    if (legacyBooksSection) {
      if (sawBooks) continue;
      out.push({ ...tab, type: 'books', title: 'Books', booksSection: legacyBooksSection });
      sawBooks = true;
      continue;
    }
    const legacyHabitsSection = LEGACY_HABITS_TABS[(tab as { type: string }).type];
    if (legacyHabitsSection) {
      if (sawHabits) continue;
      out.push({ ...tab, type: 'habits', title: 'Habits and Goals', section: legacyHabitsSection });
      sawHabits = true;
      continue;
    }
    if (isLegacyChecklistSection(tab)) {
      if (sawChecklists) continue;
      out.push({ id: tab.id, type: 'checklists', title: 'Checklists', lastUsedAt: tab.lastUsedAt });
      sawChecklists = true;
      continue;
    }
    if ((tab as { type: string }).type === 'timetable') {
      if (sawSchool) continue;
      out.push({ ...tab, type: 'seqta', title: 'School' });
      sawSchool = true;
      continue;
    }
    if (RETIRED_SETTINGS_TABS.has(tab.type)) {
      if (sawSettings) continue;
      out.push({ ...tab, type: 'settings', title: 'Settings' });
      sawSettings = true;
      continue;
    }
    if (tab.type === 'seqta') {
      if (sawSchool) continue;
      sawSchool = true;
    }
    if (tab.type === 'settings') {
      if (sawSettings) continue;
      sawSettings = true;
    }
    if (tab.type === 'habits') {
      if (sawHabits) continue;
      sawHabits = true;
    }
    if (tab.type === 'checklists') {
      if (sawChecklists) continue;
      sawChecklists = true;
    }
    if (tab.type === 'books') {
      if (sawBooks) continue;
      sawBooks = true;
      out.push({ ...tab, title: 'Books' });
      continue;
    }
    out.push(tab);
  }
  return out;
}

/** Takes the strip back down to MAX_TABS by closing its least-recently-used tab that has nothing
 *  riding on it. The tab being opened and the tab the person was already looking at are never the
 *  victim. When every other tab is dirty or saving, nothing is closed and the strip is allowed to
 *  grow past the cap. */
export function evictOldest(
  tabs: TabInstance[],
  keepIds: Array<string | null>
): { tabs: TabInstance[]; autoClosed: AutoClosedTab | null } {
  if (tabs.length <= MAX_TABS) return { tabs, autoClosed: null };
  const victim = tabs
    .map((tab, index) => ({ tab, index }))
    .filter(({ tab }) => !keepIds.includes(tab.id) && !hasUnsavedTabWork(tab.id))
    .sort((a, b) => a.tab.lastUsedAt - b.tab.lastUsedAt || a.index - b.index)[0];
  if (!victim) return { tabs, autoClosed: null };
  return {
    tabs: tabs.filter((t) => t.id !== victim.tab.id),
    autoClosed: { tab: victim.tab, index: victim.index },
  };
}

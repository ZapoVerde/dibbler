/**
 * @file frontend/src/lib/tabIdentity.ts
 * @stamp 2026-11-30
 * @architectural-role Pure Function — what identifies a tab, and what an open action plans to do
 * @description
 * A tab used to be identified by its view type alone, which is why every view could be open exactly
 * once. It is now identified by `(type, target)`: the type says which view, the target says which
 * record that view is showing (a recipe id, say). No target means the view's own landing page, and
 * there is at most one of those per type — which is also what a tab persisted before targets existed
 * means, so the migration is the absence of a field rather than a converter.
 *
 * `planSummon` is the whole open-or-focus decision as a value rather than a mutation, so the rule can
 * be exercised in Node without React, storage or a DOM. It deliberately stops short of closing
 * anything: when it answers "open", the caller (`useTabs`) adds the tab and applies the LRU cap. The
 * cap needs the unsaved-work registry, which is a different concern from identity, and keeping that
 * split is what lets this module import nothing at all.
 *
 * This file is separate from `hooks/tabModel.ts` because of that one property. tabModel is the tab
 * algebra that *applies* plans (eviction, legacy migration) and it imports the tab-work registry,
 * which makes it unloadable by a plain Node script. Identity has no such dependency, so the check can
 * run the real rule rather than read the source and hope.
 *
 * @api-declaration
 *   viewKey(type, target) — the identity string for a destination: "type" or "type:target".
 *   tabKey(tab) — a tab's identity, from its type and target.
 *   findViewTab(tabs, type, target) — the tab showing that (type, target), or undefined.
 *   touch(tab, now) — the same tab with lastUsedAt set to `now`.
 *   isClaimable(tab) — true for a legacy blank tab or a chat tab with no chatId yet.
 *   isChatPage(tab) — true for a chat or legacy blank tab.
 *   keepOnlyChatPage(tabs, keepId) — drops every chat page except `keepId` (or all when null).
 *   planSummon(tabs, activeTabId, type, target, title) — focus, claim or open, as a discriminated
 *     value; never mutates and never evicts.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */
import type { SummonableType, TabInstance } from '../hooks/useTabs';

/** A destination's identity: the type, plus the record it shows. Two tabs with the same key are the
 *  same destination and must never both exist. */
export function viewKey(type: string, target: string | undefined): string {
  return target === undefined ? type : `${type}:${target}`;
}

/** A tab's identity. Its target is optional, so a persisted tab from before targets existed keys as
 *  its bare type — which is exactly the landing page it now means. */
export function tabKey(tab: Pick<TabInstance, 'type' | 'target'>): string {
  return viewKey(tab.type, tab.target);
}

/**
 * The tab showing one view's record, or undefined. A targetless lookup only matches a targetless
 * tab — that is the rule that keeps the recipe board and one recipe from being the same tab.
 */
export function findViewTab(
  tabs: TabInstance[],
  type: SummonableType,
  target: string | undefined,
): TabInstance | undefined {
  const key = viewKey(type, target);
  return tabs.find((tab) => tabKey(tab) === key);
}

export function touch(tab: TabInstance, now: number): TabInstance {
  return { ...tab, lastUsedAt: now };
}

// A tab still open on its landing state — a legacy 'blank' tab (pre-chat-first-default, kept so
// tabs persisted before this change keep working), or a 'chat' tab nobody has typed into yet
// (no chatId). Either is fair game for summon()/openChat() to claim in place; anything else is
// real content and, per the tab-strip design, never changes type again once created.
export function isClaimable(tab: TabInstance | undefined): boolean {
  return tab?.type === 'blank' || (tab?.type === 'chat' && !tab.chatId);
}

// Both a chat and a legacy 'blank' tab are a "chat page" for the one-conversation-at-a-time rule:
// the blank tab is just a chat page that hasn't picked its type yet. Specialist views (lists,
// notes, calendar, …) are never closed by opening a chat.
export function isChatPage(tab: TabInstance): boolean {
  return tab.type === 'chat' || tab.type === 'blank';
}

/** Drops every chat page except `keepId` (or all of them when `keepId` is null), leaving the
 *  specialist-view tabs someone has open untouched. */
export function keepOnlyChatPage(tabs: TabInstance[], keepId: string | null): TabInstance[] {
  return tabs.filter((t) => !isChatPage(t) || t.id === keepId);
}

/** What an open action should do. Both `claim` and `open` carry the tab as it should end up, so
 *  applying a plan needs no knowledge of titles, types or targets — only a list to put it in. */
export type SummonPlan =
  | { kind: 'focus'; tabId: string }
  | { kind: 'claim'; tab: TabInstance }
  | { kind: 'open'; tab: TabInstance };

/**
 * The whole open-or-focus decision for one summon.
 *
 *   1. A tab already showing this exact (type, target) is focused — a second click on the same
 *      recipe must not open a second tab.
 *   2. Otherwise the open action may claim the page the person is on, but only while it is still a
 *      landing state (`isClaimable`). That is why clicking a recipe card opens a *new* tab: the
 *      active tab is the recipes board, which is real content and is never replaced.
 *   3. Otherwise a new tab is asked for.
 *
 * `title` is the tab's label; a view opening a record supplies the record's name so the strip reads
 * "Chicken Parmigiana" rather than a second "Recipes".
 */
export function planSummon(
  tabs: TabInstance[],
  activeTabId: string | null,
  type: SummonableType,
  target: string | undefined,
  title: string,
  now = Date.now(),
  id = () => crypto.randomUUID(),
): SummonPlan {
  const existing = findViewTab(tabs, type, target);
  if (existing) return { kind: 'focus', tabId: existing.id };

  const active = tabs.find((t) => t.id === activeTabId);
  if (active && isClaimable(active)) {
    // Built from scratch rather than spread: the claimed tab was a landing state, so any
    // view-specific field it carried (a chatId, a section) belongs to the view being replaced and
    // must not travel into the one being opened.
    return {
      kind: 'claim',
      tab: { id: active.id, type, target, title, lastUsedAt: now },
    };
  }

  return { kind: 'open', tab: { id: id(), type, target, title, lastUsedAt: now } };
}

/** Applies the part of a plan that touches the tab list, leaving the LRU cap to the caller — that is
 *  where the unsaved-work registry lives, and identity should not have to know about it. */
export function applySummonPlan(
  tabs: TabInstance[],
  plan: SummonPlan,
  now = Date.now(),
): TabInstance[] {
  if (plan.kind === 'focus') {
    return tabs.map((t) => (t.id === plan.tabId ? touch(t, now) : t));
  }
  if (plan.kind === 'claim') {
    return tabs.map((t) => (t.id === plan.tab.id ? plan.tab : t));
  }
  return [...tabs, plan.tab];
}

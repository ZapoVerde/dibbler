/**
 * @file frontend/src/lib/viewRegistry.ts
 * @stamp 2026-11-11
 * @architectural-role Pure Function — the single registry of specialist views, split by layer
 * @description
 * Three files used to hold the same list of view labels and drift apart: this one (the app menu),
 * `useTabs.ts`'s SUMMON_LABELS (the tab title) and `TypePicker.tsx` (the legacy landing picker).
 * Shopping existed in the last two but not the first, which is why a whole view had no way in.
 *
 * It is now the only list, and it is split along the line that actually matters to an install:
 * **platform destinations, and add-ons.** Core and installable used to be shuffled together —
 * Recipes sat beside Lists, Email beside Vision — so the menu said nothing about what an install
 * had chosen to install. The add-on half is now built from `GET /v1/plugins`, which means a
 * core-only deployment shows no add-on section at all.
 *
 * What stays here is the platform half plus the label/icon metadata for every view, because a tab
 * title must resolve even for a view whose add-on is currently disabled: a persisted tab is still a
 * tab. Filtering what the *menu offers* is `menuGroups()`'s job, not `viewLabel()`'s.
 *
 * Grouping is by what the destination is, not by department: "capture a thought" and "rotate an API
 * key" are not peers. Each group carries one glyph for its family, so a scan reads as a handful of
 * kinds of destination rather than a dozen unrelated icons.
 *
 * The grouping is icon-led: a destination belongs to the group whose glyph it echoes — list as the
 * workspace's lists, note/document/stack as paper, calendar/checklist as the recurring day,
 * chart/gear as the machine. That is the test when a view is added: find the glyph family it belongs
 * to, and only mint a new group when nothing fits.
 *
 * Two corrections in this revision, both from looking at the actual menu rather than the code:
 *
 *   - **Prompt Stacks moved to System.** It is configuration of how a chat assembles its context —
 *     the same kind of thing as the Settings page it shares a glyph family with — not a document
 *     you keep. It sat under "Notes & docs" because it is stored as rows, which is a fact about the
 *     database rather than about the destination.
 *   - **Checklists became "Daily routines".** The old name described the container and hid the
 *     feature: these are day-of-week, time-windowed routines that appear on the landing deck while
 *     their window is open and reset each occurrence. A person who forgot the feature existed is the
 *     evidence the name was wrong.
 *
 * Icons are keys into ui/Icon.tsx, not emoji — emoji render at OS-dependent weight and colour, so
 * they were the one place the typographic system visibly stopped.
 *
 * @api-declaration
 *   PLATFORM_GROUPS — the core sections of the menu, in render order.
 *   ADD_ON_GROUP_KEY — the stable key of the generated add-on section.
 *   menuGroups(plugins) — the menu as rendered: platform groups, then one add-on group when any
 *     add-on contributes a view and is enabled. `plugins` is REQUIRED at every layer, including
 *     here and in the components that call it: a default of `[]` made "the caller forgot" look
 *     identical to "this deployment is core-only", which is how a wired catalogue once produced a
 *     menu with no add-ons at all.
 *   viewMeta(type) — label and icon for any view type, enabled or not.
 *   viewLabel(type) — the tab title for a view type.
 *   groupFor(type, plugins) — the group owning a view type, or undefined for chat/blank.
 *   disabledOwnerOf(type, plugins) — the package owning a view that is currently disabled, if any.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */
import type { SummonableType } from '../hooks/useTabs';
import type { IconName } from '../ui/Icon';

export interface ViewOption {
  type: SummonableType;
  label: string;
  icon: IconName;
}

export interface ViewGroup {
  /** Stable id: React key, DOM id seed, and what an "open group" is remembered by. */
  key: string;
  heading: string;
  /** The family glyph shown on the group row. */
  icon: IconName;
  items: ViewOption[];
}

/** One enabled add-on and the views it contributes, as `GET /v1/plugins` reports them. */
export interface PluginMenuItem {
  id: string;
  name: string;
  enabled: boolean;
  views: { type: string; sections: string[] }[];
  /** The loader's reason when this package failed to load, else null. Present for a member because
   *  a vanished tab with no explanation reads as a broken app, and Settings → Plugins — the only
   *  other place this appears — is admin-gated. */
  error?: string | null;
}

export interface PlatformViewGroup {
  key: string;
  heading: string;
  icon: IconName;
  items: ViewOption[];
}

export const PLATFORM_GROUPS: PlatformViewGroup[] = [
  {
    key: 'collections',
    heading: 'Lists & plans',
    icon: 'list',
    items: [
      { type: 'lists', label: 'Lists', icon: 'list' },
      { type: 'shopping', label: 'Shopping', icon: 'basket' },
    ],
  },
  {
    key: 'records',
    heading: 'Notes & docs',
    icon: 'document',
    items: [
      { type: 'notes', label: 'Notes', icon: 'note' },
      { type: 'documents', label: 'Documents', icon: 'document' },
      // Books moved to the add-on section when its package absorbed the Library: the whole
      // workspace — shelf, reading record and download source — now appears or disappears with one
      // checkbox, so a row that survived on its own would be a half-truth.
    ],
  },
  {
    key: 'time',
    heading: 'Time',
    icon: 'calendar',
    items: [
      { type: 'calendar', label: 'Calendar', icon: 'calendar' },
      { type: 'timeline', label: 'Timeline', icon: 'clock' },
      { type: 'checklists', label: 'Daily routines', icon: 'checklist' },
      // Habits and School both moved to the add-on section. Habits left last: `goals`,
      // `postmortems` and `quotes` now declare the sections they own, so the row is generated from
      // whichever of them is enabled — and disappears when none is. Keeping a platform row would
      // have left a tab strip whose sections were all turned off.
    ],
  },
  {
    key: 'capture',
    heading: 'Capture',
    icon: 'mail',
    items: [{ type: 'vision', label: 'Vision', icon: 'eye' }],
  },
  {
    key: 'system',
    heading: 'System',
    icon: 'gear',
    items: [
      { type: 'promptstacks', label: 'Prompt Stacks', icon: 'stack' },
      { type: 'usage', label: 'Usage', icon: 'chart' },
      // The menu is the only way in. It stays the complete inventory of destinations rather than
      // leaving one behind a glyph elsewhere in the chrome.
      { type: 'extensions', label: 'Extensions', icon: 'cubes' },
      { type: 'settings', label: 'Settings', icon: 'gear' },
    ],
  },
];

/** The generated section's key. Stable, so an expanded/collapsed state survives a reload. */
export const ADD_ON_GROUP_KEY = 'add-ons';

/**
 * Label and icon for every view type, including the ones an add-on currently owns. Kept as one map
 * rather than derived from the menu because a persisted tab must resolve its title even when the
 * add-on that owns it is disabled — the tab still exists, so its title has to.
 */
const VIEW_META: Record<string, { label: string; icon: IconName }> = {
  lists: { label: 'Lists', icon: 'list' },
  shopping: { label: 'Shopping', icon: 'basket' },
  notes: { label: 'Notes', icon: 'note' },
  documents: { label: 'Documents', icon: 'document' },
  books: { label: 'Books', icon: 'book' },
  manga: { label: 'Manga', icon: 'book' },
  book: { label: 'Book', icon: 'book' },
  irc: { label: 'Library', icon: 'headphones' },
  calendar: { label: 'Calendar', icon: 'calendar' },
  timeline: { label: 'Timeline', icon: 'clock' },
  checklists: { label: 'Daily routines', icon: 'checklist' },
  habits: { label: 'Habits and Goals', icon: 'sprout' },
  promptstacks: { label: 'Prompt Stacks', icon: 'stack' },
  usage: { label: 'Usage', icon: 'chart' },
  // The Extensions tab is core chrome, not an add-on: it exists to describe the add-ons, so it must
  // be reachable when none of them are working. Its menu row uses `cubes`.
  extensions: { label: 'Extensions', icon: 'cubes' },
  settings: { label: 'Settings', icon: 'gear' },
  // Add-on-owned views. Present here so a persisted tab title resolves while the add-on is off.
  recipes: { label: 'Recipes', icon: 'pot' },
  mealplan: { label: 'Meal Plans', icon: 'calendarDays' },
  email: { label: 'Email', icon: 'mail' },
  seqta: { label: 'School', icon: 'cap' },
  transit: { label: 'Transit', icon: 'clock' },
  records: { label: 'Records', icon: 'bookmark' },
  'us-expat-tax': { label: 'US Expat Tax', icon: 'document' },
  vision: { label: 'Vision', icon: 'eye' },
};

export function viewMeta(type: string): { label: string; icon: IconName } {
  return VIEW_META[type] ?? { label: type, icon: 'document' };
}

/** The tab title / menu label for a view type. */
export function viewLabel(type: SummonableType): string {
  return viewMeta(type).label;
}

/**
 * The menu as rendered: platform groups first, then one group collecting the add-on destinations.
 *
 * Four rules, each from a real case rather than from tidiness:
 *
 *   - **A view already offered by the platform stays there.** A package contributing only a *section*
 *     of a platform view adds no row: the platform view owns that destination and filters itself.
 *   - **One row per view type, not per package.** Two packages contributing sections of the same view
 *     must not produce two identical rows.
 *   - **Label each row with the view's own name, never the package's.** Using the package name gave
 *     `recipes` and `mealplan` two rows both reading "Recipes", because one package owns both. The
 *     view names are already what a person looks for: Recipes, Meal Plans, Books, Habits and Goals.
 *   - **Nothing is drawn when nothing is enabled.** A core-only household sees no add-on section at
 *     all, rather than an empty heading claiming there is more to install.
 *
 * The section sits *before* System, not after it. System is the footer — usage and settings, the
 * places you go to change something rather than to do something — so anything after it is only
 * reachable by scrolling past the least-used part of the menu. Add-ons are destinations; they belong
 * with the destinations.
 */
export function menuGroups(plugins: readonly PluginMenuItem[]): ViewGroup[] {
  const groups: ViewGroup[] = PLATFORM_GROUPS.map((group) => ({ ...group, items: [...group.items] }));

  const platformTypes = new Set<string>(
    PLATFORM_GROUPS.flatMap((group) => group.items.map((item) => item.type)),
  );

  // type -> the enabled packages contributing to it, so a shared view gets one row.
  const byType = new Map<string, string[]>();
  for (const plugin of plugins) {
    if (!plugin.enabled) continue;
    for (const view of plugin.views) {
      if (platformTypes.has(view.type)) continue;
      const owners = byType.get(view.type) ?? [];
      if (!owners.includes(plugin.name)) owners.push(plugin.name);
      byType.set(view.type, owners);
    }
  }

  // One row per view, labelled by the view. `byType` already collapses the packages that share a
  // view, so two packages contributing sections produce one entry rather than two.
  const addOnItems: ViewOption[] = [...byType.keys()]
    .map((type) => ({ type: type as SummonableType, ...viewMeta(type) }))
    .sort((a, b) => a.label.localeCompare(b.label));

  if (addOnItems.length > 0) {
    // Before System, which stays last as the footer. This is the fix for the section being
    // unreachable on a narrow window: appended after Settings, it sat below the fold.
    const systemIndex = groups.findIndex((group) => group.key === 'system');
    const addOnGroup: ViewGroup = {
      key: ADD_ON_GROUP_KEY,
      heading: 'Add-ons',
      icon: 'download',
      items: addOnItems,
    };
    if (systemIndex === -1) groups.push(addOnGroup);
    else groups.splice(systemIndex, 0, addOnGroup);
  }

  return groups;
}

/** Every option in the rendered menu, flattened. */
export function menuOptions(plugins: readonly PluginMenuItem[]): ViewOption[] {
  return menuGroups(plugins).flatMap((group) => group.items);
}

/** The group owning a view type, or undefined for chat/blank/unknown types. */
export function groupFor(type: string | undefined, plugins: readonly PluginMenuItem[]): ViewGroup | undefined {
  if (!type) return undefined;
  return menuGroups(plugins).find((group) => group.items.some((item) => item.type === type));
}

/**
 * The package that owns a view type and is currently **disabled**, or undefined.
 *
 * The case this exists for: tabs persist in localStorage by view type, so a School tab survives the
 * add-on being switched off. Without this the tab still opens and renders nothing, which reads as a
 * broken app rather than as a setting. The app cannot close the tab for the person either — they may
 * not be the admin who made the change, and re-enabling would not bring the tab back.
 *
 * A view claimed by two packages is not reported as disabled while either one is enabled: `habits`
 * is the live example, where `quotes` and `goals` each own sections and one being off leaves the
 * workspace working.
 */
export function disabledOwnerOf(
  type: string | undefined,
  plugins: readonly PluginMenuItem[],
): PluginMenuItem | undefined {
  if (!type) return undefined;
  const owners = plugins.filter((plugin) => plugin.views.some((view) => view.type === type));
  if (owners.length === 0) return undefined;
  if (owners.some((plugin) => plugin.enabled)) return undefined;
  return owners[0];
}

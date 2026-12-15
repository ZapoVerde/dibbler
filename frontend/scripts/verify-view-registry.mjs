// Proves the menu split: platform destinations stay put, add-ons are generated from what loaded,
// and a shared view does not become two rows.
//
// Four rules, each of which would be a visible bug if it inverted:
//
//   1. A core destination never moves, even when an add-on is enabled.
//   2. A disabled add-on removes its row; a core-only deployment shows no add-on section at all.
//   3. Two packages contributing sections of ONE view produce one row, not two.
//   4. `viewLabel` resolves for a view whose add-on is off, because a persisted tab still needs a
//      title.
//
// The module is pure and imports nothing but types, so Node 22's type-stripping can load the real
// source — the same approach as verify-habits-sections.mjs.
//
// Run: node scripts/verify-view-registry.mjs   (from frontend/)

import { readFileSync } from 'node:fs';
import {
  ADD_ON_GROUP_KEY,
  PLATFORM_GROUPS,
  disabledOwnerOf,
  groupFor,
  menuGroups,
  menuOptions,
  viewLabel,
} from '../src/lib/viewRegistry.ts';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const typesOf = (groups) => groups.flatMap((group) => group.items.map((item) => item.type));

// --- 1. the platform half is fixed and contains no add-on row --------------------------------
{
  const platform = typesOf(PLATFORM_GROUPS);
  assert(platform.includes('lists') && platform.includes('notes') && platform.includes('documents'),
    'the platform groups carry the core destinations');
  assert(platform.includes('promptstacks'), 'Prompt Stacks is a platform destination (System), not an add-on');
  assert(!platform.includes('recipes') && !platform.includes('email') && !platform.includes('mealplan'),
    'no add-on-owned view is hardcoded in the platform half');
  assert(!platform.includes('seqta'),
    'School is not in the platform half — the School package declares it, so the row is generated with the add-on');
  assert(!platform.includes('books'),
    'Books is not in the platform half either, for the same reason');

  const system = PLATFORM_GROUPS.find((group) => group.key === 'system');
  assert(system?.items.some((item) => item.type === 'promptstacks'),
    'Prompt Stacks sits in System, beside Usage and Settings — it configures a chat rather than storing a document');
}

// --- 2. a core-only household gets no add-on section -----------------------------------------
{
  const groups = menuGroups([]);
  assert(!groups.some((group) => group.key === ADD_ON_GROUP_KEY), 'no add-on section when nothing is enabled');
  assert(typesOf(groups).length === typesOf(PLATFORM_GROUPS).length, 'and the menu is exactly the platform half');
}

// --- 3. an enabled add-on with a view appears in the add-on section --------------------------
{
  const groups = menuGroups([
    { id: 'email', name: 'Email', enabled: true, views: [{ type: 'email', sections: [] }] },
  ]);
  const addOns = groups.find((group) => group.key === ADD_ON_GROUP_KEY);
  assert(addOns !== undefined, 'an add-on contributing a view creates the section');
  assert(addOns.items.some((item) => item.type === 'email'), 'and the view is listed in it');
  assert(addOns.items.some((item) => item.label === 'Email'), 'a single-owner view is labelled by the view, which happens to match the package');
}

// --- 4. a disabled add-on contributes nothing ------------------------------------------------
{
  const groups = menuGroups([
    { id: 'email', name: 'Email', enabled: false, views: [{ type: 'email', sections: [] }] },
  ]);
  assert(!typesOf(groups).includes('email'), 'a disabled add-on has no menu row');
  assert(!groups.some((group) => group.key === ADD_ON_GROUP_KEY), 'and an all-disabled catalogue draws no section');
}

// --- 5. a package with no view is not a menu entry -------------------------------------------
{
  const groups = menuGroups([
    { id: 'weather', name: 'Weather', enabled: true, views: [] },
  ]);
  assert(!groups.some((group) => group.key === ADD_ON_GROUP_KEY), 'a tools-only add-on adds no menu row');
}

// --- 6. Books is an add-on view now, and appears exactly once -------------------------------
{
  // `books` absorbed the `library` package and declares the whole workspace. It moved out of the
  // platform half, so it must appear once, in the add-on section, and not twice.
  const groups = menuGroups([
    { id: 'books', name: 'Books', enabled: true, views: [{ type: 'books', sections: ['book', 'library', 'records', 'irc'] }] },
  ]);
  const booksRows = typesOf(groups).filter((type) => type === 'books');
  assert(booksRows.length === 1, 'Books appears exactly once after becoming an add-on');
  assert(groups.some((group) => group.key === ADD_ON_GROUP_KEY),
    'and it lives in the add-on section, not the platform half');
}

// --- 6a. School follows the same rule, and disappears when its package is off ----------------
{
  // This is the assertion the SEQTA move exists to make true. Before it, `seqta` was hardcoded in
  // the platform half, so turning the package off removed the view renderer but left a menu row
  // pointing at eighteen routes that would answer 404.
  const on = menuGroups([
    { id: 'seqta', name: 'School', enabled: true, views: [{ type: 'seqta', sections: [] }] },
  ]);
  assert(!typesOf(PLATFORM_GROUPS).includes('seqta'), 'School is no longer hardcoded in the platform half');
  assert(typesOf(on).filter((type) => type === 'seqta').length === 1, 'an enabled School adds exactly one row');
  assert(on.find((group) => group.key === ADD_ON_GROUP_KEY)?.items.some((item) => item.type === 'seqta'),
    'and that row is in the add-on section');

  const off = menuGroups([
    { id: 'seqta', name: 'School', enabled: false, views: [{ type: 'seqta', sections: [] }] },
  ]);
  assert(!typesOf(off).includes('seqta'), 'a disabled School contributes no menu row at all');
  assert(viewLabel('seqta') === 'School', 'but a persisted School tab still resolves its title');
}

// --- 6a2. Habits left the platform half once its sections declared owners ---------------------
{
  // The last hardcoded destination. `goals`, `postmortems` and `quotes` each declare the sections
  // they own, so the row is generated from whichever of them is enabled — and with all three off,
  // the destination does not exist. Leaving it in the platform half would have kept a menu row
  // whose four tabs were all turned off.
  assert(!typesOf(PLATFORM_GROUPS).includes('habits'),
    'Habits and Goals is not hardcoded in the platform half');

  const allOff = menuGroups([
    { id: 'goals', name: 'Goals', enabled: false, views: [{ type: 'habits', sections: ['goals'] }] },
    { id: 'postmortems', name: 'Postmortems', enabled: false, views: [{ type: 'habits', sections: ['postmortem'] }] },
    { id: 'quotes', name: 'Quotes', enabled: false, views: [{ type: 'habits', sections: ['urge', 'quotes'] }] },
  ]);
  assert(!typesOf(allOff).includes('habits'), 'with every owning package off, the destination is gone');

  const goalsOnly = menuGroups([
    { id: 'goals', name: 'Goals', enabled: true, views: [{ type: 'habits', sections: ['goals'] }] },
    { id: 'postmortems', name: 'Postmortems', enabled: false, views: [{ type: 'habits', sections: ['postmortem'] }] },
    { id: 'quotes', name: 'Quotes', enabled: false, views: [{ type: 'habits', sections: ['urge', 'quotes'] }] },
  ]);
  const rows = typesOf(goalsOnly).filter((type) => type === 'habits');
  assert(rows.length === 1, 'one enabled owner is enough to keep the destination, exactly once');
  assert(viewLabel('habits') === 'Habits and Goals',
    'and a persisted Habits tab still resolves its title with every package off');
}

// --- 6b. a package owning only SECTIONS of a view still contributes its row ------------------
{
  // `quotes` declares `{ type: 'habits', sections: ['urge','quotes'] }` — two of the four sections.
  // It owns part of a view, not the whole thing, and the menu must still offer the destination: with
  // `goals` off, Quotes is the only thing behind it. The row is generated once however many packages
  // contribute, which is what assertion 7 covers.
  const groups = menuGroups([
    { id: 'quotes', name: 'Quotes', enabled: true, views: [{ type: 'habits', sections: ['urge', 'quotes'] }] },
  ]);
  const habitsRows = typesOf(groups).filter((type) => type === 'habits');
  assert(habitsRows.length === 1, 'a section contribution still yields exactly one row for its view');
  assert(groups.some((group) => group.key === ADD_ON_GROUP_KEY),
    'and the row participates in the add-on section rather than being hardcoded');
}

// --- 6c. one package owning two views gets two rows, distinct labels ------------------------
{
  // The bug this catches: labelling by the package name gave `recipes` and `mealplan` two rows
  // both reading "Recipes", so a person looking for Meal Plans could not find it and a person
  // looking at Recipes saw it twice.
  const groups = menuGroups([
    { id: 'recipes', name: 'Recipes', enabled: true, views: [{ type: 'recipes', sections: [] }, { type: 'mealplan', sections: [] }] },
  ]);
  const labels = groups
    .find((group) => group.key === ADD_ON_GROUP_KEY)
    .items.map((item) => item.label)
    .sort();
  assert(labels.join(',') === 'Meal Plans,Recipes', `two views of one package keep their own labels (got ${labels.join(',')})`);
}

// --- 6d. the add-on section sits before System, not after it --------------------------------
{
  // Appended last, the section fell below the fold on a narrow window: System is the footer, so
  // anything after it is reachable only by scrolling past the least-used part of the menu.
  const groups = menuGroups([
    { id: 'email', name: 'Email', enabled: true, views: [{ type: 'email', sections: [] }] },
  ]);
  const headings = groups.map((group) => group.heading);
  const addOnAt = headings.indexOf('Add-ons');
  const systemAt = headings.indexOf('System');
  assert(addOnAt !== -1 && systemAt !== -1, 'both sections are present');
  assert(addOnAt < systemAt, `Add-ons comes before System (got ${headings.join(' > ')})`);
  assert(headings[headings.length - 1] === 'System', 'System stays last, as the footer');
}

// --- 7. two packages sharing one view produce one row ----------------------------------------
{
  // goals + postmortems + quotes all contribute sections of the `habits` view. Three rows would look
  // like three duplicate menu entries.
  const groups = menuGroups([
    { id: 'goals', name: 'Goals', enabled: true, views: [{ type: 'habits', sections: ['goals'] }] },
    { id: 'postmortems', name: 'Postmortems', enabled: true, views: [{ type: 'habits', sections: ['postmortem'] }] },
    { id: 'quotes', name: 'Quotes', enabled: true, views: [{ type: 'habits', sections: ['urge', 'quotes'] }] },
  ]);
  const habitsRows = groups.flatMap((group) => group.items).filter((item) => item.type === 'habits');
  assert(habitsRows.length === 1, 'three packages contributing sections of one view yield one row');
  assert(habitsRows[0].label === 'Habits and Goals',
    'a multi-owner view is labelled with the view name, not with one of the packages');
}

// --- 8. groupFor finds the add-on group for an active tab -----------------------------------
{
  const plugins = [{ id: 'email', name: 'Email', enabled: true, views: [{ type: 'email', sections: [] }] }];
  assert(groupFor('email', plugins)?.key === ADD_ON_GROUP_KEY, 'groupFor locates a view in the add-on section');
  assert(groupFor('notes', plugins)?.key === 'records', 'groupFor still locates a platform view');
  assert(groupFor(undefined, plugins) === undefined, 'groupFor returns undefined for chat/blank');
}

// --- 9. a persisted tab still resolves its title with the add-on off ------------------------
{
  assert(viewLabel('email') === 'Email', 'viewLabel resolves an add-on view with no catalogue passed');
  assert(viewLabel('mealplan') === 'Meal Plans', 'and a second view of the same add-on');
  assert(viewLabel('checklists') === 'Daily routines', 'and the renamed routine view');
}

// --- 9b. a persisted tab whose add-on is off is reported, not rendered blank -----------------
{
  // The bug this catches: tabs persist by view type, so a School tab outlives its package being
  // switched off. The app cannot close it (the change may not be the person's), so the honest
  // outcome is a placeholder — which needs a name, which needs this lookup.
  const off = disabledOwnerOf('seqta', [
    { id: 'seqta', name: 'School', enabled: false, views: [{ type: 'seqta', sections: [] }] },
  ]);
  assert(off?.name === 'School', 'a disabled add-on is named, so its tab can say which package is off');

  const on = disabledOwnerOf('seqta', [
    { id: 'seqta', name: 'School', enabled: true, views: [{ type: 'seqta', sections: [] }] },
  ]);
  assert(on === undefined, 'an enabled add-on reports nothing disabled');

  assert(disabledOwnerOf('notes', []) === undefined,
    'a core view has no owner to be disabled, so it is never reported');
  assert(disabledOwnerOf(undefined, []) === undefined, 'and no type asks nothing');

  // Two packages can own sections of ONE view. The workspace still works while either is enabled,
  // so it must not be reported as disabled until both are off.
  const shared = [
    { id: 'quotes', name: 'Quotes', enabled: true, views: [{ type: 'habits', sections: ['urge'] }] },
    { id: 'goals', name: 'Goals', enabled: false, views: [{ type: 'habits', sections: ['goals'] }] },
  ];
  assert(disabledOwnerOf('habits', shared) === undefined,
    'a shared view with one owner enabled is not reported as disabled');
  assert(
    disabledOwnerOf('habits', shared.map((plugin) => ({ ...plugin, enabled: false })))?.name !== undefined,
    'and it is reported once every owner is off',
  );
}

// --- 10. menuOptions flattens exactly what the groups contain --------------------------------
{
  const plugins = [{ id: 'email', name: 'Email', enabled: true, views: [{ type: 'email', sections: [] }] }];
  assert(
    menuOptions(plugins).length === typesOf(menuGroups(plugins)).length,
    'menuOptions and menuGroups cannot disagree about what is offered',
  );
}

// --- 11. every menu consumer requires the catalogue, not an optional prop --------------------
{
  // The bug this catches, verbatim: `plugins?: readonly PluginMenuItem[]` with a `= []` default made
  // "the caller forgot the prop" indistinguishable from "this deployment is core-only", so the menu
  // silently showed no add-on section while the catalogue was wired everywhere but one place.
  //
  // A required prop turns that into a compile error. This check asserts the source still says so,
  // because a future edit could quietly re-add the `?` and nothing else would notice.
  const { readFileSync } = await import('node:fs');
  const consumers = [
    'src/components/AppMenu.tsx',
    'src/components/HomePanel.tsx',
    'src/components/TabStrip.tsx',
    'src/components/sidebar/Sidebar.tsx',
    'src/views/ChatView.tsx',
    'src/views/chat/ChatMessageList.tsx',
    'src/views/SettingsView.tsx',
    'src/components/settings/MySettingsPanel.tsx',
    'src/components/settings/MyIntegrationsPanel.tsx',
  ];

  for (const file of consumers) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const optional = /plugins\?\s*:\s*readonly PluginMenuItem\[\]/.test(source);
    const defaulted = /plugins\s*=\s*\[\]/.test(source);
    assert(!optional, `${file} declares plugins as required, so a missing prop is a compile error`);
    assert(!defaulted, `${file} does not default plugins to an empty list, which would look like "core only"`);
  }
}

// --- 5. the shell renders package views generically ------------------------------------------
//
// The regression this catches: a view is installed, enabled, listed in the menu and bundled, but
// App.tsx only renders the types with bespoke props — so the tab is blank. Manga was that bug.
{
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert(
    /pluginView\(tab\.type\)/.test(app),
    'App hands every unhandled tab type to pluginView, so a new add-on renders without a core edit',
  );
  assert(
    /EXPLICIT_PLUGIN_VIEWS/.test(app),
    'the bespoke views are excluded from the generic branch by name, not by accident',
  );
}

console.log(process.exitCode === 1 ? '\nsome checks failed' : '\nview registry: all checks passed');

/**
 * @file frontend/src/lib/pluginViews.ts
 * @stamp 2026-11-13
 * @architectural-role Pure Function — the generated seam through which a package contributes UI
 * @description
 * Every package that ships UI exports `plugins/<id>/ui/registry.ts` (host-owned) or
 * `plugins-ext/<id>/ui/registry.ts` (a drop-in checkout); this file globs both roots eagerly at
 * build time and merges them into the lookup tables the shell renders from. Adding a view, a rail or
 * an Extensions panel is therefore a package-local edit — there is no core import list to update and
 * no registry entry to forget.
 *
 * Still deliberately build-time rather than a runtime import():
 *
 *   - A Vite build can tree-shake and type-check the globbed modules; a runtime `import()` of a
 *     path built from an HTTP response cannot be either.
 *   - A package's UI cannot be installed at runtime in this deployment model anyway — installing a
 *     package is placing a directory and rebuilding (docs/modularity.md §6, trust boundary). A
 *     dynamic loader would promise hot-swap that nothing else in the lifecycle supports.
 *   - The glob is static: a registry file that fails to compile fails the build, and
 *     `verify-plugin-ui.mjs` checks that every `ui/` directory has one.
 *
 * What a plugin's UI may import is unchanged and deliberate: `ui/` primitives, `api/client`,
 * `api/clientHttp`, the `lib/` modules, and `hooks/`. It must not import a view, a component tree,
 * or anything from `orchestrator/` — the server shape reaches it only through `api/types` or, for
 * a package that owns its endpoint family, its own wire types. The registry imports only the
 * package's own components and the type module `lib/pluginUiTypes.ts`.
 *
 * The registry is keyed by view type, matching `viewRegistry.ts`, so the menu and this table cannot
 * disagree about which destination exists: the menu decides whether to *offer* a row, this decides
 * what that row renders once opened.
 *
 * @api-declaration
 *   pluginView(type) — the component for a view type, if a package supplies one.
 *   pluginRail(type) — the left-rail panel for a view type, if a package supplies one.
 *   pluginExtensionPanel(id) — the bespoke part of a package's Extensions entry, if it ships one.
 *   pluginViewOwnsTitleBar(type) — true when the shell must not draw its shared title bar.
 *   pluginViewOwner(type) — the static package id for a view type, even when it is disabled.
 *
 * @contract
 *   assertions:
 *     purity:          pure (a lookup table; the components it names are not)
 *     state_ownership: []
 *     external_io:     []
 */
import type { ComponentType } from 'react';
import type {
  PluginExtensionPanelProps,
  PluginRailProps,
  PluginUiModule,
  PluginViewProps,
} from './pluginUiTypes';

/**
 * `eager: true` makes this a static import of every matching module at build time — the same
 * tree-shaking and type-checking as a hand-written import list, without the list. The generic is
 * the module's exported shape; `verify-plugin-ui.mjs` checks the id against the directory.
 */
const MODULES = import.meta.glob<{ default: PluginUiModule }>(
  ['../../../plugins/*/ui/registry.ts', '../../../plugins-ext/*/ui/registry.ts'],
  { eager: true },
);

const PLUGIN_VIEWS: Record<string, ComponentType<PluginViewProps> | undefined> = {};
const PLUGIN_RAILS: Record<string, ComponentType<PluginRailProps> | undefined> = {};
const PLUGIN_EXTENSION_PANELS: Record<string, ComponentType<PluginExtensionPanelProps> | undefined> = {};
const PLUGIN_SECTIONS: Record<string, ComponentType<any> | undefined> = {};
const PLUGIN_OWNER: Record<string, string> = {};
const OWN_TITLE_BAR = new Set<string>();

// Object.values follows the glob's key order (path order), which only matters if two packages
// claim the same view type. `verify-plugin-ui.mjs` refuses that, so the merge is deterministic.
for (const module of Object.values(MODULES)) {
  const ui = module.default;
  if (!ui) continue;

  for (const [type, component] of Object.entries(ui.views ?? {})) {
    // Each view declares its own props; widening it to the shell's contract happens here, at the
    // one boundary that hands components to App.tsx.
    PLUGIN_VIEWS[type] = component as ComponentType<PluginViewProps>;
    PLUGIN_OWNER[type] = ui.id;
  }

  for (const [type, component] of Object.entries(ui.rails ?? {})) {
    PLUGIN_RAILS[type] = component as ComponentType<PluginRailProps>;
  }

  if (ui.panel) {
    PLUGIN_EXTENSION_PANELS[ui.id] = ui.panel as ComponentType<PluginExtensionPanelProps>;
  }

  for (const [key, component] of Object.entries(ui.sections ?? {})) {
    // A section is a component another package's view renders; its props are that view's business,
    // so the seam hands it through untyped rather than widening to PluginViewProps.
    PLUGIN_SECTIONS[key] = component;
  }

  for (const type of ui.ownTitleBar ?? []) OWN_TITLE_BAR.add(type);
}

export function pluginView(type: string): ComponentType<PluginViewProps> | undefined {
  return PLUGIN_VIEWS[type];
}

/** The component for a section key, if a package supplies one. Used by a view that composes
 *  sections owned by other packages; the key is the one declared on the manifests. */
export function pluginSection(key: string): ComponentType<any> | undefined {
  return PLUGIN_SECTIONS[key];
}

export function pluginRail(type: string): ComponentType<PluginRailProps> | undefined {
  return PLUGIN_RAILS[type];
}

export function pluginExtensionPanel(
  id: string,
): ComponentType<PluginExtensionPanelProps> | undefined {
  return PLUGIN_EXTENSION_PANELS[id];
}

export function pluginViewOwnsTitleBar(type: string): boolean {
  return OWN_TITLE_BAR.has(type);
}

/** The package that contributes a view, from the static registry. Used by the shell when a view is
 *  persisted but the catalogue has no enabled entry for it — the bundle always knows the owner. */
export function pluginViewOwner(type: string): string | undefined {
  return PLUGIN_OWNER[type];
}

/** The shell and a package both import these, so they live in the type module and are re-exported
 *  here for the callers that already import from this file. */
export type {
  PluginExtensionPanelProps,
  PluginRailProps,
  PluginUiModule,
  PluginViewProps,
} from './pluginUiTypes';

/** Books is the one view today whose section names the app persists on a tab, so the type is
 *  re-exported here rather than making the tab store import from a package. */
export type { BooksSection } from './booksSections';

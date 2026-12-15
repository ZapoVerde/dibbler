/**
 * @file frontend/src/lib/pluginUiTypes.ts
 * @stamp 2026-11-17
 * @architectural-role Pure Function — the shapes a package's `ui/registry.ts` declares
 * @description
 * The contract between the shell and a package's UI, kept in `lib/` because both sides import it:
 * the registry files under `plugins/<id>/ui/` on one side, `pluginViews.ts` on the other. A type
 * module, not a component — importing it compiles to nothing.
 *
 * `PluginUiModule` is what a package exports from `ui/registry.ts`. The shell globs those files at
 * build time and merges them, so adding a view is a package-local edit rather than a core one.
 * The component properties are `ComponentType<any>` on purpose: each view declares its own
 * narrower props (`BooksViewProps`, `SeqtaViewProps`, …), and the registry boundary is where the
 * shell widens them to `PluginViewProps`. The cast lives in `pluginViews.ts`, not in the package.
 *
 * @api-declaration
 *   PluginViewProps — the props every package view is handed
 *   PluginRailProps — the narrower props a package's left-rail panel is handed
 *   PluginExtensionPanelProps — the props a package's Extensions panel is handed
 *   PluginUiModule — what `plugins/<id>/ui/registry.ts` exports by default *
 * @contract
 *   assertions:
 *     purity:          pure (type declarations only)
 *     state_ownership: []
 *     external_io:     []
 */

import type { ComponentType } from 'react';
import type { SummonableType } from '../hooks/useTabs';
import type { PluginMenuItem } from './viewRegistry';
import type { ViewTitleBarMeta } from './viewTitleBarMeta';

/**
 * The props every plugin-supplied view receives. Kept deliberately narrow: a package cannot be
 * handed the app shell, the tab store, or the auth object, because those are the things it would
 * have to be re-tested against on every change.
 *
 * `setReaderImmersive` is the one app-level state a view may drive, because the Books reader needs
 * the tab strip to leave the window — a full-height surface is a legitimate thing for a view to ask
 * for, and it is one boolean rather than a handle on the shell.
 */
export interface PluginViewProps {
  apiKey: string | null;
  active: boolean;
  /** True when the signed-in member may administer the deployment. A view uses it to reveal its own
   *  admin surfaces; the server still enforces every admin route. */
  isAdmin?: boolean;
  /** Bumped by an app-level action (the School rail's Refresh/Disconnect) to ask the view to
   *  re-read. A view that ignores it is unaffected. */
  refreshKey?: number;
  /** A view may lift a small metadata object for the shared title bar. Typed as the bar's own shape
   *  rather than `unknown`, so a view that lifts the wrong thing fails to compile here instead of
   *  rendering a blank pill. */
  onMetaChange?: (meta: ViewTitleBarMeta | null) => void;
  /** Restored from a persisted tab. Its meaning is the view's own. */
  initialSection?: string;
  onSectionChange?: (section: string) => void;
  /**
   * The record this tab was opened for, from `TabInstance.target` — a recipe id, say. Its meaning
   * is the view's own; the shell only carries it so a reload reopens the same record. A view that
   * does not open one tab per record ignores it, exactly as it ignores `initialSection`.
   */
  initialTarget?: string;
  /** The view knows a name the tab strip does not — the recipe it is showing, renamed. The shell
   *  writes it to the tab's label so the strip and the view cannot disagree. */
  onTitleChange?: (title: string) => void;
  /** Opens another destination in the shell — the same `summon` the app menu, the landing deck and
   *  the tab strip use. A view that links to related content (a planned meal that belongs to the
   *  recipe it was planned from) needs this rather than a URL: tabs, not routes, are the unit of
   *  navigation here, so there is no href to build. Optional, so a view that never navigates is
   *  unaffected.
   *
   *  `opts.target` opens a view at a specific record (the recipe's id, its name for the strip).
   *  Passing it is what lets one view be open several times at once. */
  onOpenView?: (type: SummonableType, opts?: { target?: string; title?: string }) => void;
  readerImmersive?: boolean;
  onReaderImmersiveChange?: (immersive: boolean) => void;
  /** The member's private-sections flag from /v1/whoami, for a view that gates part of itself.
   *  Omitted for a view that does not. */
  flagged?: boolean;
  /** The member-facing catalogue, for a view that composes sections owned by several packages.
   *  Same shape the app menu is built from. */
  plugins?: PluginMenuItem[];
}

/** The props a package's rail panel receives. Narrower than `PluginViewProps` on purpose: a rail
 *  is a column of actions, so it may write to its own endpoints and ask the view to reload, and
 *  nothing else. */
export interface PluginRailProps {
  apiKey: string | null;
  /** Called after a rail action succeeded, so the owning view re-reads. */
  onChanged?: () => void;
}

/** The props a package's Extensions entry receives when it ships one. Narrower than a view: an
 *  extension panel configures things, so it may act on its own endpoints and needs nothing else.
 *  There is no `onChanged` because nothing else on screen depends on the result. */
export interface PluginExtensionPanelProps {
  apiKey: string | null;
  /** False while another tab is showing, so a panel can skip work it would otherwise do twice. */
  active: boolean;
}

/**
 * What `plugins/<id>/ui/registry.ts` exports by default. Every property is optional except `id`,
 * because a package may own only a view, or only a rail, or only an Extensions panel.
 */
export interface PluginUiModule {
  /** The package id. `verify-plugin-ui.mjs` checks it against the directory name. */
  id: string;
  /** View type → component. Usually one; Recipes owns `recipes` and `mealplan`. */
  views?: Record<string, ComponentType<any>>;
  /** View type → the panel the app puts in the left column for that tab. */
  rails?: Record<string, ComponentType<any>>;
  /** Section key → component, for a view that composes sections owned by several packages. The
   *  shell carrying the view looks these up with `pluginSection(key)` rather than importing
   *  another package's component statically. */
  sections?: Record<string, ComponentType<any>>;
  /** The bespoke part of this package's Extensions entry, if it needs one. */
  panel?: ComponentType<any>;
  /**
   * View types whose package draws its own header, so the shell must not add the shared title bar.
   * Presentational, so it lives here rather than on the server manifest: what a package *is* has no
   * business carrying "the host should suppress its title bar".
   */
  ownTitleBar?: readonly string[];
}

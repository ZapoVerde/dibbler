/**
 * @file frontend/src/lib/viewTitleBarMeta.ts
 * @stamp 2026-11-11
 * @architectural-role Pure Function — the shape a view may hand the shared title bar
 * @description
 * A type and nothing else, in `lib/` rather than beside the component that renders it, because a
 * package needs to name this shape. A package's UI may import `lib/` and `ui/`; importing
 * `components/ViewTitleBar` for a type would drag a core component tree into a package's module
 * graph, which is exactly the coupling the plugin-UI contract forbids.
 *
 * The bar renders `portal` (dropped first on a narrow window), `updated`, and the status pill
 * (always kept). A view that lifts nothing renders no meta at all.
 *
 * @api-declaration
 *   ViewTitleBarMeta — portal, updated, and a status label with its tone.
 *
 * @contract
 *   assertions:
 *     purity:          pure (a type only)
 *     state_ownership: []
 *     external_io:     []
 */

export interface ViewTitleBarMeta {
  portal: string;
  updated: string;
  status: { label: string; tone: 'ok' | 'warn' | 'idle' };
}

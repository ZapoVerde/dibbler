# Plugins

Each subdirectory here is one microservice plugin per `docs/spec.md` §6 — an IO Wrapper per
`docs/principles.md` §8, registered with the orchestrator's tool manifest.

Each plugin package follows the same shape as `orchestrator/`: its own `package.json`,
`tsconfig.json` (extending `../../tsconfig.base.json`), and `src/` with module preambles per
`docs/conventions.md`.

A package contributes through up to four hooks, all optional and all called only when the package
is enabled (except `registerTools`, which is required):

| Hook | Contributes | Notes |
|---|---|---|
| `registerTools(deps)` | chat tools | required; may return `[]` — a view-only package is a valid example |
| `registerRoutes(deps)` | HTTP routes | composed after core's, so a package cannot shadow a core path. May include **admin** routes: `deps.authn.isAdmin` is the host's gate, so a package can own an admin surface without re-implementing the rule |
| `startBackgroundJobs(deps)` | timers, pollers | must return a stop function; a disabled package's loops never start. A sweep that prunes your own table belongs here, not in core |
| `registerProjectionSources(deps)` | event-spine sources | see below; a disabled package's source never runs |
| `ui/` (a directory) | a view and optionally a rail | registered in `frontend/src/lib/pluginViews.ts` |

**Build what only you read.** If a store exists for one package's table, construct it in that package
from `deps.db` rather than asking the host to carry it on `PluginDeps` or `HttpServerDeps`. The seams
exist for the things a package genuinely shares — Postgres, settings, credentials, the caller's
identity — not for its own tables.

The plugin's exported `info` is also its tool-domain metadata: `id`/`name`/`description` group its
tools in `list_tools`, the chat picker and the system-prompt capability note. Add an optional
`capabilitySummary` when `description` is written for developers rather than for the model (e.g. a
spec-section citation).

## A plugin owns its own setting names

A plugin that needs a setting or credential declares the names on its `info`:

```ts
export const info = {
  id: 'demo',
  name: 'Demo',
  description: '…',
  settingKeys: ['demo_widget_size'],              // orchestrator_settings.key
  credentialNames: ['demo_api_key'],              // provider_credentials.name (household-wide, encrypted)
  userCredentialNames: ['demo_user_token'],       // user_credentials.name (per member, encrypted)
  userIntegrationSettingKeys: ['demo_source_id'], // user_integration_settings.key (per member, plain)
};
```

`loadPlugins` registers these into the registry tables (migration 0113) before calling
`registerTools`, and the four tables they constrain reference those registries by foreign key. So a
name the plugin declares is accepted, and one it does not is rejected — the same protection the old
core `CHECK` vocabulary gave, without a core migration restating it.

Two rules:

- **Declare what you own, not what you read.** `household_timezone`, `fallback_*_connection_id` and
  the other core names are read by many plugins and owned by none; declaring them would have one
  plugin claiming a name the core already seeded (harmless — `on conflict do nothing` keeps the
  original owner — but it misreports who owns it).
- **Names are lowercase letters, digits and underscores**, matching the identifiers they become.

When a new domain needs a table, it still needs a migration; nothing here changes that. The point
of the registry is narrower: a setting or credential alone is no longer a reason to touch core.

## Core, add-ons, and what the checkbox means

`docs/modularity.md` is the tier list and the reasoning behind it. Read it before adding a package
here, because the first question is no longer "does this belong in a plugin" but "would a household
turn it off".

The test is about a deployment, not about code:

> **Would fifty households configure this differently? If yes it is an add-on. If no it is core.**

- **Core** has no checkbox. That now includes chat, memory, prompt stacks and presets, timers and
  routines, notes, documents (including summaries, tags and embeddings), lists, checklists, calendar
  (native events), and math.
- **Add-ons** are what a household may not want at all, or may want the capability of but not its
  outside account: `github`, `notifications`, `notion`, `recipes`, `shopping-analytics`, `weather`,
  `web`, `whatsapp`, `google-drive`. (`google` is the one connector whose extraction has not
  landed.)

The most useful pattern in that list: **the add-on is the connector, not the domain.** Lists is core
and Notion sync is an add-on; calendar is core and Google is an add-on; documents is core and Voyage
is an optional enhancement (§1 of the doc has the reasoning, and why documents stays usable without
RAG).

A checkbox controls whether **code is loaded**. A settings toggle controls whether **behaviour
happens**. Never use one to mean the other — `notifications_enabled` and `agent_routines_enabled`
are the reference cases, and both stay live settings rather than becoming checkboxes.

Package membership does not imply a checkbox: `lists`, `checklists`, `calendar` and `documents` are
core by the variance test but their code still lives here, so they leave `checkbox` unset (its
default is `false`). That is a statement about the product surface, not about where the code ought
to be; the package may still gain a `ui/` and a route family without becoming optional.

The manifest fields are all optional, so an existing package needs no edit:

```ts
export const info = {
  id: 'demo', name: 'Demo', description: '…',
  checkbox: true,               // false = a package with no user choice (default false)
  enabledByDefault: false,      // only meaningful when checkbox is true
  requires: ['lists'],          // hard deps; the checkbox is refused with the reason shown
  syncOnEnable: 'full',         // full | cursor | window | backfill | none (default none)
  surfaces: { tools: true, jobs: { disposable: true }, routeFamilies: ['demo'], views: [{ type: 'demo' }] },
};
```

Rules that keep an add-on removable:

- **No import-time IO.** The module body declares `info` and nothing else; everything happens in
  `registerTools` / `startBackgroundJobs`. This is what makes "import for the manifest, run nothing"
  safe when an add-on is disabled.
- **Never import another add-on.** Duplicate at the boundary or promote into core; there is no
  cross-package exports map and adding one would recreate the coupling the loader exists to avoid.
- **Acting on core is fine — that is what plugins are for.** Extending, mirroring or re-theming any
  core capability is the point. The boundary you may not cross is a *sibling package*: core data is
  core data no matter which directory compiles it, so if a sibling happens to host it, ask core for
  a seam rather than importing the package. `plugins/notion` subscribes to
  `@dibbler/orchestrator/list-item-events`, which `plugins/lists` notifies — see
  `docs/modularity.md` §1, "A connector acts on core, and never on a sibling".
- **`startBackgroundJobs` returns a stop function**, so disabling actually stops the timers.
- **One migration per package**, named `NNNN_<plugin-id>_*.sql`, declared in `info`.
- **Declare what a purge removes**, in `info.purge`. The tables outlive the package directory, so the
  purge must not have to read the schema to find them.
- **Ship `scripts/verify-<id>.mjs`** proving `info` plus one `registerTools` roundtrip.
- **Add no UI to ChatView.** Configuration belongs on the Settings page.

### Sections of a shared view

A package may own part of a view another package hosts, by naming the sections it fills:

```ts
surfaces: { views: [{ type: 'habits', sections: ['goals'] }] }
```

Three rules follow, all of them load-bearing:

- **The workspace filters its own tabs from the catalogue.** `frontend/src/lib/habitsSections.ts`
  reads which sections the enabled add-ons own; the package must not assume its tab stays visible.
- **A section that is not offered must not be reachable**, including from a persisted tab. The
  workspace falls back to a section it does have rather than rendering an empty panel.
- **A section whose only action needs another package's tool declares `requires`.** `postmortems`
  does exactly this: its form needs `list_goals`, so `requires: ['goals']` makes the split state a
  refusal with a reason instead of a Save button that cannot work.

## Contributing to the event spine

The events + entities projection reads a handful of source tables and writes derived rows. Core
owns three sources (email classifications, purchases, calendar). A package whose tables belong in
the spine exports one more hook:

```ts
export async function registerProjectionSources(_deps: PluginDeps): Promise<ProjectionSource[]> {
  return [seqtaContactsSource];
}
```

The loader calls it only for an **enabled** package, and `io/projectionSources.ts` composes core's
sources first. So a disabled package is not "a source that returns nothing" — its code does not run,
which is the difference between a guard and an absence. `plugins-ext/seqta/src/projection/contacts.ts`
is the worked example, and `verify-projection-sources.mjs` asserts that a package with a
`projection/` directory exports the hook.

Two rules:

- **A package may not shadow a core source id.** A duplicate is dropped and logged; core's order is
  the contract because alias provenance depends on which source resolves an address first.
- **Keep the `tableExists` guard** even though a disabled package cannot reach the code. A package
  can be enabled on a database mid-deploy, and a projection tick must not fail a user's whole batch
  for a table that is about to appear.

## Shipping a UI

A package may own its view: `plugins/recipes/ui` is the in-tree example. The contract is small but
strict, and `frontend/scripts/verify-plugin-ui.mjs` enforces all of it.

**On the manifest**, declare the destinations it fills:

```ts
surfaces: { views: [{ type: 'seqta' }] }
// or, owning part of a shared view:
surfaces: { views: [{ type: 'habits', sections: ['goals'] }] }
```

There is no separate registration step for the menu: `frontend/src/lib/viewRegistry.ts` generates an
Add-ons row from that declaration when the package is enabled, and removes it when it is not. One
consequence is worth stating: a view type declared here must **not** also appear in `PLATFORM_GROUPS`,
or the menu would offer it twice.

**In `frontend/src/lib/pluginViews.ts`** there is nothing to add: one eager glob covers both roots,
so a package's `ui/registry.ts` is picked up wherever it lives.

```ts
const MODULES = import.meta.glob(
  ['../../../plugins/*/ui/registry.ts', '../../../plugins-ext/*/ui/registry.ts'],
  { eager: true },
);
```

Two props are the seam's, not the app's: `refreshKey` (bumped when the package's rail asks for a
re-read) and `onMetaChange` (lifts a small status object into the shared title bar). A package that
needs neither ignores both. A package may also register a **rail** — the left-column panel for its
tab — through `pluginRail(type)`; the app draws the frame and the package supplies the contents.

**When both halves are the package's, the state they share is too.** A master–detail tab renders its
rail from the app's `Sidebar` frame and its detail from `App.tsx`, so they cannot share React state
the usual way. The temptation is to lift the selection into `useWorkbenchSelection` and pass it
through `App` — which is what recipes did while its view was core, and it cost four props threaded
through two unrelated components for names only that package understands.
Recipes then answered it with a module-level store, and has since answered it better by not having
two halves: the view is a board that opens each recipe in its own tab, so there is nothing to
synchronise. A package that genuinely has two halves should still reach for a module-level store with
`useSyncExternalStore` — it is safe because `pluginViews.ts` is a static registry, so the bundle holds
exactly one copy — but folding the halves into one view is the better answer when it is available.

**What `ui/` may import** is the part to get right, because a violation is silent until a refactor
breaks it:

- allowed: `@dibbler/frontend/ui`, `@dibbler/frontend/api/*`, `@dibbler/frontend/lib/*`,
  `@dibbler/frontend/hooks/*`, its own files, and npm packages
- forbidden: `@dibbler/frontend/components/*`, `@dibbler/frontend/views/*`, `@dibbler/orchestrator/*`,
  another package's `ui/`, or climbing out with `../../..`

Three lessons from doing it:

- **A package may own its endpoint family.** `plugins-ext/seqta/ui/api/` holds its client functions and
  its wire types; core keeps only `clientHttp`, `ApiError` and `authHeaders`. Adding 18 endpoints and
  30 types to `frontend/src/api/` for one package would have been the wrong direction.
- **A shape the shell and a package both need belongs in `lib/`.** `ViewTitleBarMeta` moved out of
  `components/ViewTitleBar` for exactly this reason — a package may not import a core component, not
  even for a type. The same rule sent `GenerateShoppingListResult` to core's `api/types/lists.ts`:
  the package's tool produces it, core's `ShoppingView` renders it.
- **A core view that calls a package's tool must gate on the catalogue.** `ShoppingView` reads
  `GET /v1/plugins` and replaces its "generate from meal plan" button with a sentence when recipes is
  off. A button that fails with "unknown tool" is worse than an explained absence.


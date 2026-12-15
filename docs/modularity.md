# Modularity: What Is Core, What Is an Add-on, and What the Checkbox Means

This doc settles one question: which parts of Dibbler are the platform, and which are additions a
deployment may remove. It exists because the answer was being discovered one argument at a time,
and a boundary that is rediscovered per feature is not a boundary.

The test the rest of the doc applies:

> **Would fifty households configure this differently? If yes it is an add-on. If no it is core.**

That question is about a deployment, not about code, and it is the only reason a checkbox exists. It
replaces the earlier formulation ("core is what every other thing assumes"), which was true but could
not be decided — every dependency looked like an argument for core.

---

## 1. Two questions that are always confused

| Question | Decides | Consequence |
|---|---|---|
| Does the code live in `orchestrator/` or a package under `plugins/`? | Build, tests, dependency direction | Engineering detail, invisible to a person |
| Would an install turn this off? | Whether Settings draws a checkbox | Product surface |

These are independent. A package can have no checkbox (it is universal, but its code has not moved
yet), and core code can be optional (nothing does this today — it is the thing to avoid). The first
version of this doc collapsed them into one tier list, which is why "bundled" felt wrong: it was a
tier defined by mechanics, offered to the user as a choice.

**A control nobody would operate should not be drawn.** So the checkbox list is decided by the
variance test alone, and `plugins/` membership no longer implies removable.

### The test splits in two, and the split is the useful part

A household may need **the capability** but not **the connection**. Those are different questions,
and separating them is what makes "lists feels core, but Notion doesn't" simultaneously true of two
different halves of the same feature.

> **Add-on if the deployment may not have the capability at all.**
> **Add-on if the capability is universal but its link to an outside account is optional.**
> **Core is what is left: universal capability, no outside account required.**

The second clause gives the pattern that shows up three times in the codebase:

| Domain | Core | Connector add-on |
|---|---|---|
| Documents | file, row, chunks, lexical search, summary, tags | embeddings (Voyage) |
| Calendar | native events, `TodayAgenda`, link targets | Cozi/Outlook ICS, Google OAuth |
| Lists | `lists`, `list_items`, sharing, the shopping list | Notion sync (`plugins/notion`) |

The code already supports all three: Notion is a separate package that no-ops when no member has
connected, `add_list_item` works fully without a token, and `create_calendar_event` writes
`source = 'native'` with nothing external configured. **The plugin unit is the connector, not the
domain.**

### A connector acts on core, and never on a sibling

That table is the clearest statement of the rule, so it is worth saying what the Notion extraction
had to solve. Lists is core and owns `list_items`; the mirror of those rows is an add-on. The
add-on therefore has to *act on core data*, which is exactly what a plugin is for — an add-on may
extend, mirror, re-theme or otherwise change any core capability.

What it may not do is reach into the package where that core capability happens to live. `plugins/`
membership is a build detail; Lists' rows are core data regardless of which directory compiles them.
So when the mirror lived inside `plugins/lists`, `plugins/recipes` could not use it and copied it
instead — two implementations of one rule, which is what rule 2 in §6 predicts and forbids.

The resolution is a seam **owned by core** and consumed in one direction:

```
plugins/lists ──notify──▶ @dibbler/orchestrator/list-item-events ◀──subscribe── plugins/notion
```

Lists announces a change after its write commits; the add-on subscribes at load and mirrors. Neither
imports the other, a disabled add-on simply unsubscribes, and `plugins/recipes` needs no copy because
the one subscriber covers every writer of `list_items`. A core capability gained an optional
extension without core knowing which extension exists.

This is the shape to reach for whenever an add-on needs to act on core across a package boundary: a
core-owned registry, notification in one direction, subscription in the other. Do not add a
cross-package exports map — that is the coupling the loader exists to avoid, and it inverts the
dependency instead of removing it.

### Core

- the relational store, RLS, the field cipher, authentication
- the settings and credential stores (`orchestrator_settings`, `provider_credentials`,
  `user_credentials`, and the registry tables from `0113_key_registry.sql`)
- the HTTP surface and its route registry
- named LLM connections, the adapters, and `io/llm/llmGate.ts` (principles.md §14)
- the chat loop: turns, durability, streaming, tool discovery, prompt assembly, per-chat allow-lists
- the tool registry itself — `toolRegistry.ts`, `toolDiscovery.ts`, `toolCapabilities.ts`
- **household and chat memory** — injection (`server/chatContext.ts`), sync (`chatMemorySync/`), tools
- **prompt stacks** — the resolver (`server/promptAssembly/promptStack.ts`,
  `util/assemblePromptStack.ts`), the tables, the tools
- **prompt presets** — the saved system-prompt snippets ChatSettings edits
- **timers, alarms and agent routines** — `scheduled_jobs`, `active_timers`, both poll loops
- **notes** — `notes` and its five tools
- **documents, in full** — the git file, the `documents` row, chunks, lexical search, summaries,
  tags, and embeddings
- **lists** — `lists`, `list_items`, sharing, the shopping list
- **checklists** — `checklists`, `checklist_items`, completions
- **calendar (native)** — `calendar_events`, `TodayAgenda`, link targets
- **math** — `calculate`, `date_math`, `money_math`, `convert_units`

Three of those are argued rather than assumed, because each has a plausible claim to being a plugin:

- **Lists** cannot be disabled under the invariant in §3. `calendar_events.linked_list_item_id` and
  `active_timers.linked_list_item_id` are foreign keys *into* `list_items`, `recipes` writes
  `list_items` directly, and `ShareListModal` is a core component that calls a lists tool. Turning
  lists off means turning off calendar, timers and recipes with it — not a state anyone wants.
- **Checklists** is mounted on the landing deck (`HomePanel` → `DailyChecklists`), the same argument
  that keeps Canvas, `PinnedNotesDrawer` and `TimerStrip` from being removable. It also has no
  tables reached from outside, one credential-free poll, and no plausible off state.
- **Calendar** does reach out, but reaching out is not the test, or SEQTA and vision would fail it
  too. Two core surfaces depend on it: `NoteEditor` promotes a reminder through
  `create_calendar_event`, and `TodayAgenda` calls `get_calendar_schedule`. "Never populated" is a
  data state (an empty calendar renders as empty), not an off state.

### Add-ons

Deliberately no sub-headings: every entry below is a checkbox, default **off**, and the row's own
text comes from the manifest rather than from this list. A fresh install starts with core only;
everything here is opted into.

| Add-on | Package | Why an install differs |
|---|---|---|
| `chat-muse` | `plugins/chat-muse` | Reads the current chat and makes one nested model call; an install may prefer chat without it |
| `github` | `plugins/github` | Per-member PAT; writes off by default |
| `notifications` | `plugins/notifications` | Requires an ntfy server and topic; a live kill switch already exists. Unset on this deployment (self-hosted ntfy retired, 2026-11-23), so the package is off |
| `notion` | `plugins/notion` | A per-member Notion grant and data source; lists work fully without it |
| `recipes` | `plugins/recipes` | Fetches arbitrary URLs and calls a model to extract; genuinely optional |
| `shopping-analytics` | `plugins/shopping-analytics` | Meaningless until purchase history exists |
| `weather` | `plugins/weather` | No key, but irrelevant to an install that asks nothing about weather |
| `web` | `plugins/web` | Requires a paid search or grounding key |
| `whatsapp` | `plugins/whatsapp` | Requires a linked device and a bridge container |

**Nine rows, nine checkboxes.** Every in-tree package with `checkbox: true` is in the table. Drop-in
packages are listed by their own repositories, not here (`docs/external-plugins.md`).

The reverse case is `habits`: one menu row, two packages, two switches. That is not the `library`
situation — disabling `postmortems` keeps Goals working, and vice versa — so collapsing them into
one checkbox would overstate what turning it off does. `postmortems` therefore declares
`requires: ['goals']` (its goal picker needs `list_goals` and its rows hold an FK into `goals`), and
Settings refuses the pair's split state with the reason on the row.

**Two structural notes**, because both were discovered rather than decided:

- **Goals and postmortems are one add-on.** They came from one migration, one view hosts both
  sections, and the packages are already coupled in the direction of the arrow: `listGoalsTool`
  left-joins the `postmortems` table to compute `postmortem_count`, while postmortems only ever reads
  `goals` to validate ownership and `postmortems.goal_id` is nullable. Merging is what the code
  already does. The cost is stated and accepted: you cannot have goals without postmortems.
- **Quotes and Urge are one add-on, and urge is not a capability.** `urge` has no table at all;
  `UrgeView` calls `list_quotes` and `punch_quote`, and `urgeEpisode.ts` is a pure naming convention
  that resolves a quote's `source` to an episode note. Urge is a presentation over the quotes table,
  so it needs no separate switch.

That makes the three packages the first place the manifest does real section-level work rather than
view-level ownership:

```ts
// quotes      — two faces of one capability
surfaces: { views: [{ type: 'habits', sections: ['urge', 'quotes'] }] }
// goals
surfaces: { views: [{ type: 'habits', sections: ['goals'] }] }
// postmortems — requires: ['goals']
surfaces: { views: [{ type: 'habits', sections: ['postmortem'] }] }
```

All three off, and the Habits and Goals entry leaves the menu. One off, and the workspace shows only
the sections it still owns. `frontend/src/lib/habitsSections.ts` reads that ownership from the
catalogue rather than a hardcoded map, and `verify-habits-sections.mjs` asserts the filtering — which
is what stops a disabled add-on leaving a tab whose every action answers "unknown tool".

**One connector is still a core module rather than a package**, and it is recorded as a deviation in
§12 rather than pretended here: the `google` connector is core (`io/gmail`, `io/googleCalendar`, plus
their OAuth routes) attached to core domains. It is not in the table above because until it is
extracted there is no package to switch off — the correct row would be "removes Gmail and Google
Calendar sync", which is a capability of a core domain falling back to its core-only behaviour.

Notion *was* in that paragraph and no longer is. `plugins/notion` (§9 pass 14) owns the client, the
outbound mirror, the inbound poll and the per-member connection now, which makes the Lists row above
true. The extraction also produced the pattern the `google` one should follow: a core-owned registry
(`@dibbler/orchestrator/list-item-events`) that core notifies and the add-on subscribes to, so
neither package imports the other. `io/gmail` and `io/googleCalendar` have the same shape of problem
— their route families and stores are core while the sync belongs to an add-on candidate — and the
same answer applies.

`seqta` used to be the other entry in this paragraph. It is now a package (§9), and the School tab
is a generated add-on row rather than a hardcoded platform one — the move that made "turning School
off" a truthful sentence rather than a hidden tab in front of eighteen live routes.

### Default-off is a migration problem, not a manifest problem

`enabledByDefault` defaults to `false`, which is the right manifest default and the wrong answer for
an existing deployment: every add-on currently registers unconditionally, so the first deploy after
this lands would silently remove Email, GitHub and the Library from an install that uses them.

The fix is a seed, and the seed has a trap worth naming. `db/migrations/` runs on a **fresh** volume
through `docker-entrypoint-initdb.d`, so a migration that "seeds everything enabled to preserve
behaviour" runs on a brand-new install too — handing every new household every add-on, the
exact opposite of the intent. The ledger cannot discriminate either: on a fresh install the initdb
pass has already applied every file before `db/migrate.sh` exists.

The reliable signal is data, not bookkeeping:

> **Seed `plugin_state` with every add-on enabled only when the database already has an install in
> it** — a non-system `users` row, a note, or a list item. Fresh volume means no rows means clean
> defaults.

I would do this at boot in the orchestrator rather than in SQL: it can apply the same check, log why
it seeded (`plugin_state empty on an established database — enabling installed add-ons to preserve
behaviour`), and is idempotent. Either placement works; the discriminator is the part that cannot be
skipped.

### Documents is core *and* usable without RAG

Embeddings are a connection — Voyage — which under the connector rule above would read as an add-on.
The resolution is not to bend the rule but to state the narrower one it was standing in for:

> **A core capability may have an optional enhancement. What makes something an add-on is that a
> household might not want the capability — not that one provider behind it is optional.**

Nobody wants an install without a place to keep documents. Some will not have a Voyage key. Both are
fine, and the code nearly already reflects it:

| Path | Without embeddings |
|---|---|
| `save_document` → git file, chunk rows | works — no `embeddings` rows and a nullable `summary_short` are supported |
| `get_document` | works |
| `list_documents` | works — already ranked with `ts_rank` over `setweight(heading_path,'A')` and `content,'B'` |
| `search_documents` | **throws** — needs a query vector and the active space id |
| `recall_chat_history` | **throws** — the same shape over `chat_chunks` |
| chat memory injection | works — text only |
| `chatMemorySync` | works — a missing active space archives the chunk and its summary without an `embeddings` row and logs, rather than crashing the tick |

Lexical search therefore already exists, as `list_documents(search)`; semantic search is an
acceleration of it. Making embeddings optional without changing those two queries would be worse than
leaving them to throw: with no `embeddings` row the join returns nothing for that space, but a query
that forgot the space predicate would rank arbitrary rows; the search is explicit about the active
space instead (db/migrations/0127). The fallback must therefore be explicit: use
vectors when they exist, otherwise rank lexically, and say which one answered, the same way
`deep_research` names the row that responded.

The second half of this is a separate defect, and it is narrower now that the embeddings half is
handled: `saveDocument` still runs the *model* annotations and the embeddings in one `Promise.all`,
with no catch for the model:

```ts
const [summaryShort, documentEmbed, chunksEmbed, chunkTags] = await Promise.all([
  summarizeDocument(deps.llm, ...),        // still throws when the model misbehaves
  embedBatchesOrNull(deps.embeddings, [...]),  // no active space degrades to no rows
  embedBatchesOrNull(deps.embeddings, [...]),
  tagChunks(deps.llm, ...),                // still throws on a malformed response
]);
```

**Saving a document still fails if the model is unavailable.** For a core capability that is
backwards: the file and the row are the thing, and summary, tags and vectors are annotations.
Commit the file and chunks first, then annotate best-effort, retriable over `documents` rows whose
`summary_short is null`. That also supplies the backfill in §7 for free, and it means documents
saved during a model outage pick themselves up when it returns.

---

## 2. Two axes: loading and behaviour

These are constantly confused, and the confusion is the main way a checkbox becomes a lie.

> **A checkbox controls whether code is loaded. A settings toggle controls whether behaviour
> happens. Never use one to mean the other.**

`notifications` is the reference case. `notifications_enabled` is a live setting read on every
send, so turning it off stops delivery on the next call with no restart; the add-on is only the
tool and its settings panel. Unchecking the *add-on* removes `send_push_notification` from the
manifest. Those are different acts and both are useful.

`agent_routines_enabled` is the same shape for autonomy: read before every dispatch, written by
both a human kill switch and a budget breach. It is deliberately *not* a checkbox, because turning
off unattended spend must not require a process restart.

So when a feature straddles the line — its tools in a package, its runtime in core — the resolution
is never "add a checkbox". It is either promote the runtime into core, or move it out.

### The runtime generation

The tool registry, composed routes, projection sources, package catalogue and job stop functions are
one **RuntimeGeneration** (`orchestrator/runtimeRegistry.ts`). The composition root
(`bootstrap/tooling.ts`) builds a candidate with jobs off, commits `plugin_state` only after that
build succeeds, swaps the pointer, then stops the old generation's jobs and starts the new one's.
Readers ask `runtime.current()` per request, turn or tick rather than caching a generation, so an
in-flight turn finishes on the generation it captured and the next one sees the change. That is why
the admin save answers 200 `{ status: 'applied', generation }` instead of restarting; a failed
candidate leaves both the database and the running generation untouched. Packages with background
jobs must return a stop function from `startBackgroundJobs`, or disabling them only prevents the
next start.

---

## 3. The disableability invariant

> **An add-on may be disabled only if nothing in Core, and nothing in another enabled add-on,
> depends on it.**

That sentence names one condition but there are three kinds of dependency, and each is checked by a
different mechanism. Stating it as one invariant hid the fact that two of the three used to be
enforced by nothing at all:

| Dependency | Checked by | Failure if unenforced |
|---|---|---|
| **Hard** — needs the other package's code | `requires`; the checkbox is refused with the reason shown | a disabled package's tools silently absent from a live one |
| **Data** — reads a name or table the other owns | `key_consumers` (`docs/extensions.md` §3); purge keeps a value while any consumer survives | purging a sibling deletes a value that still works |
| **Import** — `import`s the other package | `verify-plugin-ui.mjs` / the package boundary; a build failure | a deleted directory breaks the importer's load |

Only the third is enforced by the import ban, and only for **uninstall**: disable and purge happen
without touching a file, so they are unaffected by it. That is why the other two need their own
mechanism rather than being assumed to follow.

The manifest carries the hard dependency so the UI can refuse rather than break:

```ts
export const info = {
  id, name, description, capabilitySummary,
  settingKeys, credentialNames, userCredentialNames, userIntegrationSettingKeys,
  // modularity metadata
  version: '1',
  checkbox?: boolean,               // false = a package with no user choice (default: false)
  enabledByDefault?: boolean,       // default: false. Only meaningful when checkbox is true
  requires?: string[],              // hard deps; the box is disabled with the reason shown
  syncOnEnable?: 'full' | 'cursor' | 'window' | 'backfill' | 'none',
  surfaces: {
    tools: boolean,
    jobs: { disposable: boolean },  // startBackgroundJobs returns a stop function
    routeFamilies?: string[],       // core still owns the handler; gated by plugin id
    views?: [{ type: string, sections?: string[] }],
  },
};
```

The four name arrays are on their way to being one `config:` declaration — name, kind, scope,
`required`, label, help, in a single list that is also what the credentials list and the Extensions
tab render. `docs/extensions.md` §2 is the target shape and the reason; until that migration lands,
the arrays above are the format.

`checkbox: false` is the default, and it is what lets the product surface be right before the code
moves. `lists`, `checklists`, `calendar` and `documents` pass the variance test as core, but their
code is still packages; moving ~5,000 lines to delete a checkbox that was never going to be drawn is
work with no user-visible payoff. Leaving them at the default states the correct thing today and
defers the relocation to whenever each is next touched for another reason.

The consequence is a short, explicit rollout: a package appears in Settings only when someone adds
`checkbox: true` to it. That is the "move the existing packages onto the interface" step, done one
package at a time, with no package ever sprouting a control nobody asked for.

There is deliberately no `core: true`. Core is the absence of a checkbox, not a flag a package sets
about itself; and a package without a checkbox is not the same claim as core code, which is why the
distinction is two fields rather than one status.

Every field is optional except `id`, `name` and `description`, and `pluginLoader.ts`'s
`isPluginInfo` validates only the fields it knows about, so the existing packages remain valid
without edits.

---

## 4. Who changes it, and at what scope

**Enablement is admin-only and deployment-wide, because that is the only scope the architecture has.**
`loadPlugins` runs once at boot and produces one `ToolRegistry`, handed to every request through
`HttpServerDeps.tools`; `turnCoordinator` closes over that same instance; `startBackgroundJobs`
starts one set of timers for the process. There is no per-user registry, and manufacturing one would
mean either N registries or filtering every tool definition on every turn. So "the admin manages
enablement on everyone's behalf" is not a delegation — it is what the shape already is.

The permission machinery exists and needs nothing new: `withAdmin` (server/http/routes/adminGate.ts)
gates every admin route with two doors — the static `DIBBLER_ADMIN_API_KEY`, or an Access identity
resolving to a member flagged `is_admin`. `io/users.ts`'s bootstrap rule ("while nobody is flagged,
every member is admin") means a fresh install can turn things on immediately, flagging the first
admin closes it, and clearing the last flag reopens it rather than locking anyone out.

What is per-member sits one layer below enablement, and already works that way:

| Layer | Scope | Stored in | Set by |
|---|---|---|---|
| Installed | deployment | `plugins/` | a deploy |
| **Enabled** | **deployment** | `plugin_state` | **admin** |
| Configured | per member | `user_credentials`, `user_integration_settings`, `user_github_settings` | the member |
| In a chat's tool list | per chat | `chat_sessions.tool_names` | the member (or the LLM, within the list) |

That split is the whole answer to "does the admin control my mailbox?": **the admin decides which
capabilities the deployment has; each member decides which of their own accounts back them.** `google`
is the case to hold up — the admin enables the capability, and each member's own OAuth grant is the
one used for their own mail and events; one member's grant is never read on another's behalf
(`userIntegrations` enforces it).

One gap worth naming rather than discovering: tool visibility is per **chat**, not per member. A
member who does not want GitHub tools in their chats edits each chat's picker; there is no per-member
default. The precedent for one would be `users.default_prompt_stack_id` (migration 0049); a
`users.default_tool_names` would be the matching shape. Deliberately deferred — it is a preference,
not enablement, and the existing allow-list already bounds every chat.

Because the switch is deployment-wide, the Settings text carries the load:

> Plugins are enabled for the whole household. Turning one off removes it for every member,
> including in their chats. Individual accounts (Google, Notion, GitHub) are connected per member
> under My settings.

Without that sentence, "I turned it off and my partner still sees it" is the first support question.

---

## 5. Why an add-on is not just its tools

A feature can appear on four surfaces. All four are now manifest-driven for the packages that declare
them, which is what makes the checkbox honest.

| Surface | Contributed by the package? | Gated? |
|---|---|---|
| Tools | yes — `registerTools` | yes — a disabled package's tools are never registered |
| Background jobs | yes — `startBackgroundJobs` | yes — the loop is never started, so its stop function is moot |
| HTTP routes | yes — `registerRoutes`, composed by `pluginRoutes.ts` after `CORE_ROUTES` | yes — absent when the package did not load (a disabled `seqta` answers 404) |
| Frontend view, rail, nav entry | yes — `plugins/<id>/ui`, declared in `ui/registry.ts` and merged by `frontend/src/lib/pluginViews.ts`; the menu row is generated from `surfaces.views` | yes — no loaded package, no menu row, and the build-time glob is the only door (`verify-plugin-ui.mjs`) |

This is why a checkbox that only skipped `registerTools` would have been worse than none: it would
remove a capability from the model and leave its tab in the menu, its routes answering, and its
pollers running. The four rows above are the answer to that, and `seqta` is the package that
exercises all four at once.

Surfaces that used to need the *package* to move have all moved: a package declares its route
families and registers them itself, another owns its routes and its view, and a third declares its
sections and its checkbox. What is left is package *work* rather than seam work, which is the
distinction §12's deviations are written in.

There is no new registry for the menu: `frontend/src/lib/viewRegistry.ts` is already the single list
of specialist destinations, and the add-on rows are generated from the catalogue the server returns.

Coverage is per *surface*, never per package. `surfaces.tools: true` is a claim; the live registry is
the fact, and they diverge constantly — `web` registers nothing without a Brave key, another package
registers two tools without its token. So the UI derives counts from the registry and coverage from
the manifest, and shows the disagreement: "Removes 0 tools (no `brave_api_key` configured)" is a real
row, and it can only come from asking the registry rather than reading prose.

---

## 6. Adding an add-on: the contract

These rules are what make an add-on genuinely removable. The first three hold today and are restated
because a broken one is silent; the rest are new.

1. **No import-time IO.** The module body declares `info` and nothing else. Everything happens in
   `registerTools` / `startBackgroundJobs`. This is what makes "import for the manifest, run nothing"
   safe.
2. **An add-on never imports another add-on.** Cross-domain logic is duplicated at the boundary
   (`classify_section` is the remaining precedent) or promoted into core. There is no cross-package
   exports map, and adding one would recreate the coupling the loader exists to avoid.
   **Acting on core is different, and allowed** — the boundary is between *packages*, not between a
   package and the data it extends. When an add-on needs to act on core that a sibling package
   happens to compile, core owns the seam: `plugins/notion` subscribes to
   `@dibbler/orchestrator/list-item-events`, which `plugins/lists` notifies. Neither imports the
   other, and the duplication that used to exist (two Notion mirrors, one per writer) is gone.
3. **Declare what you own, not what you read.** `settingKeys`, `credentialNames`,
   `userCredentialNames`, `userIntegrationSettingKeys` name only the package's own values; core names
   like `household_timezone` are read by many and owned by none. This is checked rather than trusted:
   a package that resolves a name it did not declare fails the build (`verify-plugin-config.mjs`),
   because a read that is not declared is invisible to purge and to the credentials list both.
4. **`startBackgroundJobs` returns a stop function**, so disabling actually stops the timers. A
   package whose loop module returns an interval handle wraps it (`plugins-ext/seqta/src/index.ts`'s
   `toStop`) rather than changing the loop's own contract.
5. **One migration per package**, named `NNNN_<plugin-id>_*.sql`, and declared. A deployed check
   asserts the file was applied. This is the last real seam: `0113` removed the need for a core
   migration to add a *setting*, but not to add a *table*.
6. **Ship `scripts/verify-<id>.mjs`** proving `info` plus one `registerTools` roundtrip.
   `chat-memory`, `documents` and `email` currently have none.
7. **Add no UI to ChatView.** Configuration belongs on the Settings page or the Extensions tab.
   ChatView is already the largest view in the frontend; the tool picker, Canvas and the prompt
   controls all landed there and it should stop being the default shelf.
8. **Comment every table you create**, and declare its ownership — see below.
9. **A view lives in `plugins/<id>/ui` (or `plugins-ext/<id>/ui` for a drop-in), and reaches core only
   through the seam** — `ui/`, `api/`, `lib/`, `hooks/`, its own files, and npm packages.
   `verify-plugin-ui.mjs` enforces it. Three consequences worth knowing before writing one:
   - A package may own its endpoint family: the School package's `ui/api/` holds 18 client functions
     and their wire types. Core keeps only the shared plumbing (`clientHttp`, `ApiError`,
     `authHeaders`). Growing `api/client.ts` for a package's private endpoints is the mistake this
     avoids.
   - A shape both the shell and a package need belongs in `lib/`, not `components/` —
     `ViewTitleBarMeta` moved for exactly this reason.
   - A package may supply its **rail** (the left-column panel for its tab) as well as its view, via
     `pluginRail(type)`. The app owns the frame; the package owns what is in it.
10. **Configuration goes in the Extensions tab, secrets go in the one credentials list, and the app
    goes in Settings.** A package may draw its own Extensions panel for what a form cannot express
    (a package's named connections, a "Test connection" button); it may not draw a field for a name
    it did not declare. `docs/extensions.md` is that surface's own doc — its first table is the part
    to read before adding a setting.

The build side also needs collapsing. A new package currently requires editing `Dockerfile` three
times — a `COPY` line, an `npm ci`-ordering line, and an explicit `npm run build --workspace=` line
— for one fact the root `package.json`'s `plugins/*` glob already knows.

### Rule 8: a package describes the tables it creates

A package that creates tables must say what they are. The convention already exists in this repo —
23 `comment on` statements across `0113`, `users.is_admin`, `llm_calls`, the vision columns — but
nothing consumes it, and a package that invents a table today owes it no description at all.

Two kinds of metadata, deliberately kept apart, because they answer different questions and one of
them must not be parsed as prose.

**Descriptive — database comments.** What a table is for, what a column means, its units, its closed
vocabulary. Free text, for humans and for the LLM.

```
comment on table  X       is '…';                       -- what it is, and when it exists
comment on column X.y     is '…';                       -- meaning, units, allowed values
comment on column X.y     is 'encrypted:field-cipher';  -- ciphertext, not plaintext
```

The existing comments are good and underused; the convention is only worth stating because it is
about to become checkable.

**Operational — a table, not a comment.** The purge sequence needs facts it must not read out of
prose: who owns a table, whether a surviving table's foreign key makes a drop impossible, whether a
column holds ciphertext. Prose with a machine-readable prefix would work until one typo silently
changed behaviour — the same class of bug as a misspelled manifest field. So:

```sql
create table table_ownership (
  table_name  text primary key,
  plugin_id   text,          -- null = core
  purge_order int,           -- leaves first, when a purge has to empty rather than drop
  droppable   boolean,       -- false when a surviving table has an FK into it
  note        text
);
```

`droppable` is the column that earns its place. A download table was not droppable while a reading
table held an FK into it (§11); a later migration made both the same package's, so the purge order
now handles it and `droppable` records the truth either way. Recording it makes the purge sequence
read a fact instead of re-deriving the FK graph at runtime, and makes the reason visible when a purge
reports "emptied, not dropped".

**The ciphertext case is the one with teeth.** `io/fieldCipher.ts`'s own header says it protects
*"currently unstructured_notes.raw_text and .summary_short"* — and nothing checks that. Encryption
happens in `providerCredentials`, `llmConnections`, `imageConnections`, `seqta/sessionStore` and the
image-connection store, so the header is already out of date. The only record that a `text` column is
ciphertext is a comment in a module preamble, which is exactly the failure metadata should prevent: a
bare `text` column that looks like plaintext and gets read as if it were.

**Scope, stated honestly.** 96 tables and ~1,180 columns. Every *table* gets a comment — that is 96
lines and it is the high-value half. Columns only where the name is misleading or a fact isn't
evident from the type: `reasoning_tokens`, `cache_write_tokens`, the `vector_embed` exception (never
encrypted, because pgvector must read it), ciphertext columns, `external_id` (unique per source, not
globally), `visibility` (a vocabulary with no `CHECK`). Roughly 150 columns, not 1,180 — a comment
that says "the user's timezone" on a column that no longer stores one is worse than no comment, and
commenting everything guarantees that outcome.

**The check.** Split across two deployed scripts. the deployment's table-metadata check holds
the metadata assertions: every public table has a comment, every table has a row in
`table_ownership`, a named owner is an installed package, and every column the cipher encrypts
carries the `encrypted:` comment (the set is derived from `cipher.encrypt(` call sites). It fails
the deploy rather than warning, because an uncommented table in a package is a package that hasn't
finished being one. the deployment's migration-state check is the other half — the ledger, the
key registry and the `db/schema.sql` snapshot — which is where the key-registry assertions live.

**What the comments are for.** Three consumers, two of which currently drop them on the floor:
`describe_table` and `list_tables` should return them (neither queries `col_description` or
`obj_description` today), so the agent stops guessing what `llm_calls.reasoning_tokens` means; and
`db/schema.sql` keeps its `--no-comments` flag, because the snapshot is a photograph of structure and
prose in a diff is churn, not signal.

### The target: self-contained, removable, updateable

The model to aim at is SillyTavern's *extensions*: a folder that carries its own UI, its own assets,
its own manifest, and can be enabled, disabled, updated and deleted without touching the host. That
is the right shape, and Dibbler is currently four of five on it. What follows is the honest gap list,
measured against `sillytavern-test`'s loader (`src/plugin-loader.js`, `src/endpoints/extensions.js`)
rather than against the idea of one.

| Property | SillyTavern | Dibbler today |
|---|---|---|
| Own directory | folder per extension | **already true** |
| Self-contained UI | static ES modules fetched at runtime, `js` named in the manifest | **no** — one Vite bundle; every view imported in `App.tsx` |
| Table initiation | none — ST has no database | **no** — one global ordered migration stream |
| Own files | the folder *is* the files | **partly** — documents volume is global |
| Removable | `fs.rm` the folder | **no** — leaves tables, keys, credentials, volume data |
| Updateable | `git pull` at boot, `auto_update` per extension | **no** — `deploy.sh` syncs HEAD and rebuilds |

Five things to add, in the order they block the others.

**1. A migration discovery mechanism and ledger.** A plugin's tables need `plugins/<id>/migrations/`
discovered alongside `db/migrations`, applied in a defined order (core first, then plugins by
`loading_order`, because a plugin table may reference `users`), and recorded in a ledger keyed by
`(plugin_id, filename)` rather than filename alone. Without this, "table initiation" is a promise the
code cannot keep, and `db/migrate.sh` — which scans the two plugin roots now, `plugins/` and
`plugins-ext/` — is where it breaks.

**2. A plugin UI delivery contract.** ST gets this free: the browser fetches `js` from a static path.
Dibbler's frontend is a single Vite build. This gap is now closed the cheaper honest way: every
package that ships UI exports `plugins/<id>/ui/registry.ts`, and `frontend/src/lib/pluginViews.ts`
globs those modules eagerly at build time. Adding a view, rail or Extensions panel is a
package-local edit; the build still tree-shakes and type-checks, and installation remains
install-by-rebuild. Runtime chunk imports driven by the served manifest (closest to ST) are still
rejected: they need a stable `mount(el, apiKey)` contract and a decision about shared React, and
they buy a reload-free install this deployment model does not otherwise have.

**3. Versioning and host-API compatibility.** Every package is `0.0.0`. ST requires `version` and has
`homePage`/`auto_update`; Dibbler needs `version` **and** an `apiVersion` requirement, because
`PluginInfo` is actively growing and a package built against an older shape must be refused with a
message rather than fail on a missing field mid-boot.

**4. A stated trust boundary.** ST can clone an arbitrary URL at runtime because its blast radius is
one person's chat app. A Dibbler add-on runs in the process holding the field-encryption key, the
Postgres pool with system scope, and every provider credential — so a remote-install button is remote
code execution with the deployment's secrets. Installs happen by placing a directory and rebuilding,
which is what `deploy.sh` already does. This is a decision to write down, not a feature to build.

**5. An uninstall contract.** Deleting the folder leaves tables, `setting_keys`/`credential_names`
rows tagged with the plugin's `owner`, encrypted credentials, and any files. ST can `fs.rm` and be
done; Dibbler must enumerate what stays. The `owner` column from `0113` already makes that list
answerable, which is why the removal dialog can be specific rather than a warning.

Copy from ST: folder-as-unit, manifest-as-source-of-truth, an enable list persisted server-side,
"a broken unit logs and is skipped", and `init`/`exit` symmetry — which for Dibbler is
`registerTools` plus `startBackgroundJobs` returning its stop function. Do not copy: runtime install
from a URL, and auto-update at boot. Both are correct for a single-user app and wrong for a process
holding shared secrets; in-place update also fights a Docker image, where the compiled code and
the source tree must agree.

---

## 7. `syncOnEnable`

A disabled add-on returns with stale data. The loops already handle most of it, because every polling
plugin performs an immediate tick at startup; what is missing is the declaration, so that the
guarantee is a contract rather than six coincidences.

```ts
syncOnEnable: 'full' | 'cursor' | 'window' | 'backfill' | 'none'   // default 'none'
```

| Add-on | Value | Mechanism |
|---|---|---|
| `email` | `window` | immediate tick, but the window must become "since last successful pass" |
| `notion` | `full` | immediate `void tick()`, full data-source reconcile; `pluginLoader` calls it in `startBackgroundJobs` |
| `google` (once extracted) | `cursor` | `sync_token` survives; a 410 falls back to full |
| Calendar ICS, if it becomes a connector | `full` | immediate `syncAllFeedsOnce`, 90-day horizon then prune |
| Documents annotation (core) | `backfill` | scan `documents` where `summary_short is null` |
| everything else | `none` | on-demand tools; nothing to resume |

`email` is the only add-on in this table today, which makes it the one that has to be right first.
The documents row is not an add-on at all: annotation is a core pass over a core table, and `backfill`
is how it recovers after an embeddings outage rather than after a toggle. It is listed here because
it is the same mechanism.

Two fixes are implied and are worth doing whether or not add-ons are ever disabled, because the same
gaps open during an ordinary multi-day outage:

- **Email's lookback is a constant.** The Email package's `src/index.ts` classifies
  `in:inbox newer_than:1d` and applies `days: 2`. A week of downtime leaves a week unclassified,
  then the immediate tick reports success. It should resume from the last successful pass.
- **Alarms replay.** `jobPoll.ts` and `agentRoutineDispatch.ts` both claim `next_run_at <= now()`,
  which encodes "due at a point in time" as "anything I missed". A month of downtime (or a disabled
  timer surface) fires every missed alarm at once. The fix is per classification: an **alarm** is a
  point-in-time event and missed ones are coalesced into one notice; a **routine** is state and runs
  once. Neither should replay as N individual firings.

`full` is also the cost of every deploy, not only every re-enable, because a deploy still starts a
new process and that runs the immediate tick. Enabling an add-on now starts a new runtime generation
and its jobs without a process restart, but the immediate tick is the same cost. Every current `full`
loop is non-blocking (`void tick()`), so it does not delay the listener — but that is a budget worth
stating, not a detail to rediscover under load.

---

## 8. Acceptance test

The claim this doc makes is falsifiable, and this is the test:

> **Boot with every add-on disabled, no Voyage key, no external credentials. Chat answers, a document
> can be saved, read, listed and searched, a note can be written, and the landing deck renders.**

Three things stood between the repository and that test when this was written. The first is now
done; two remain:

1. ✅ **Embeddings no longer gate boot.** The composition root constructs the space runtime without
   reading a credential; the first `embedQuery`/`embedDocuments` is where a missing key is reported.
   The memory loop degrades to "write no vector, log, continue" rather than crashing a tick, and
   `save_document` saves its file and rows with no `embeddings` rows when no space is usable. See
   `io/embeddingSpaces/` and `io/embeddings/degrade.ts`.
2. **`save_document` still depends on a model, and `search_documents` on a vector.** A missing
   *LLM* still fails a save, and semantic search still throws instead of falling back — see §1's
   "Documents is core and usable without RAG". The file and the row commit first; annotation is
   best-effort and retriable; semantic search falls back to the lexical ranking `list_documents`
   already uses, and says which answered.
3. **`toolDiscovery.ts` guesses when the everyday set is empty.** With no matching defaults it falls
   back to `entries.map(...)` — i.e. every tool — on the stated assumption that an empty default set
   means a verification fixture. That assumption dies the moment add-ons can be disabled. It becomes
   an explicit rule: an empty everyday set stays empty.

(Formerly a fourth item: "`defaultToolSet.ts` has no core-owned names". With notes, chat-memory,
prompt stacks, presets, timers, math, lists and calendar promoted, the everyday set becomes a core
everyday set and that resolves itself.)

One consequence of default-off worth stating in `defaultToolSet.ts`'s own header: seven of today's
everyday names belong to default-off add-ons — `web_search`, `deep_research`, `get_weather`,
`add_meal_plan_entry`, `get_meal_plan`, `get_recipe`, `get_recipes`. A fresh install's chat
therefore starts with
notes, lists, calendar, checklists, timers, math and `recall_chat_history`, and offers the rest
through discovery once the deployment ticks them on. Unregistered names are already ignored by the
registry, so nothing breaks; the list simply describes core rather than everything.

Once add-ons can be disabled, this test is the first one to run, because it is the only test that
proves the boundary rather than the wiring.

---

## 9. What moves, in order

These are **code relocations**, not additions to the checkbox list. Passes 1–8 already pass the
variance test as core; moving them is what retires the `checkbox: false` marker, and each pass is
self-contained. Pass 9 is the one entry that goes the other way — a capability the variance test
says is optional, moved into a package so the checkbox can exist.

| Pass | Package | Lines | Outcome |
|---|---|---|---|
| 1 | `plugins/notes` | 465 | tools → `orchestrator/src/tools/notes/`; package deleted. Also fixes Canvas, `PinnedNotesDrawer` and `StagingBar`, which call `create_note`/`get_notes` directly. |
| 2 | `plugins/chat-memory` | 345 | tools → core; package deleted. Runtime was already core. |
| 3 | `plugins/prompt-stacks` | 811 | tools → `orchestrator/src/tools/promptStacks/`; `slotRows.ts` moves as a pure module. Largest pass; do not put it in one file. |
| 4 | `plugins/prompt-presets` | 284 | tools → core; ChatSettings stops calling a plugin tool. |
| 5 | `plugins/temporal` | 739 | tools → core, both poll loops → `orchestrator/src/orchestrator/`, alongside `agentRoutineDispatch.ts`. No residual package: temporal does not survive as a name. |
| 6 | `plugins/math-utils` | 585 | tools → core. Four tools, no tables, no credentials, no IO — the variance test gives it no reason to be optional. |
| 7 | `plugins/checklists` | 1,023 | tools → core. Mounted on the landing deck; already `checkbox: false`. |
| 8 | `plugins/document-ingestion` | 216 | **delete.** `ingest_note` has no caller in the repository and `unstructured_notes` has no reader; its only remaining mentions are the cipher's comment naming it as a protected column, two prose asides, and an assertion in `orchestrator/scripts/verify-server.mjs` that the loader discovers it — that assertion moves to another plugin. Drop the table in a migration. |
| 9 | SEQTA → `plugins/seqta` | ~5,400 + 5,940 | **the one promotion, not a relocation.** The whole School capability as a real add-on: 54 server modules (portal session, mirror, public calendar, three loops, eighteen routes), 37 UI files (view, rail, its own API client and wire types), and sixteen tables. `seqta` was never core by the variance test; this is the pass that makes the checkbox true rather than the largest exception in the doc. |
| 10 | The event spine's source seam | ~250 | `ProjectionSource` + `composeProjectionSources`, a `registerProjectionSources` loader hook, and SEQTA's staff-email projector moved into the package. The spine's source list becomes a value passed in, so a package contributes only while enabled. Retires the repo's last core→plugin table read. |
| 11 | `plugins/recipes` UI | ~700 | `RecipesView`, `MealPlanView`, their formatters, their CSS, the recipe shapes and the sidebar browser → `plugins/recipes/ui` (the browser became `RecipesRail`). The recipe selection moved from `useWorkbenchSelection` into the package's own store, because both halves were the package's then. `ShoppingView` gates its meal-plan action on the catalogue instead of calling an unregistered tool. **Since 2026-11-30 (`docs/recipes.md`):** the rail and the store are gone. The view is a board plus one tab per recipe (`TabInstance.target`), so the package no longer has two halves to synchronise and the meal plan opens a recipe by id. |
| 12 | `email`, the rest of it (since extracted to `email`) | ~1,950 | The classifier and applier (`emailClassifier/`, `emailApply/`) → `plugins/email/src/{classifier,apply}`; the four `/v1/email/classifier` routes → the package, with the `authn` seam; the Email view, its three panels and its client → `plugins/email/ui`; both tables → `email` in `0122`. The mail projection becomes a registered source, retiring the last unguarded core→package table read. |
| 13 | `plugins/books`, the connector half | ~3,300 | The six route families (`/v1/books*`, `/v1/irc-settings`, `/v1/irc-connections*`, `/v1/irc-status`, `/v1/irc-downloads*`), both IRC stores, the book shelf/records/cover stores, `util/bookFiles`, and the 6-hour retention sweep → `plugins/books` (the package was later extracted to its own repo and is now the drop-in `plugins-ext/books`, checkout `books` — `docs/external-plugins.md`). Adds `isAdmin` to `PluginAuthn` so a package can own an admin surface without re-implementing the gate; Books later stopped using it when the Setup routes became member-writable (its fields are non-secret), but the seam stays for packages that need one. Retires core's `ircConnections`/`ircDownloads`/`ircDownloadDir` from `HttpServerDeps`, `modelRuntime` and `PluginDeps` — the package constructs what only it reads. This is the connector extraction §1 describes, done for the largest remaining case. |
| 14 | `plugins/notion` | ~900 | The Notion mirror extracted from `plugins/lists` and the copy in `plugins/recipes`: client, resolver, outbound sync, inbound poll, both checks. `notion_sync_map` → `notion` in `0124`. The two packages meet at core's `listItemEvents` registry rather than at each other, which is what let the duplicate go. The dead shared credential names from before 0099 leave core's vocabulary; the per-member Notion form in Settings is gated on the catalogue. This is the first connector extraction and the reference for `notion`/`google` on lists and calendar.

Passes 1–7 are mechanical and each retires a marker. Pass 8 is the only deletion. Pass 9 is the only
promotion, and it is the only one in the list that was *scheduled by the variance test* rather than
by a desire to shrink `orchestrator/`.

**Not scheduled here**, because they are connector extractions rather than relocations and each is
substantially larger:

- `plugins/lists` (2,462) and `plugins/calendar` (1,417) stay packages with no checkbox. The Notion
  and ICS/Google halves would become the `notion` and `google` add-ons; the core halves stay where
  they are. Both are the same shape pass 13 just did for Books — a connector whose stores, routes and
  views move together — so the pattern is proven rather than theoretical, and each is smaller than
  what Books took.
- `plugins/documents` (1,276) stays a package with no checkbox until §1's save/annotation split lands.
  Documents is core by intent; the package is where its code happens to live.
- **The event spine's last core→plugin table read is closed** (passes 10 and 12). `plugins-ext/seqta`
  and the Email package both export `registerProjectionSources`, and `io/projectionSources.ts` composes
  core's two remaining sources with whatever enabled packages registered. A disabled School or Email
  contributes nothing, so the spine no longer reads a package's table — and
  `verify-projection-sources.mjs` asserts no core module imports either package.

Note the sequencing this implies for the checkbox work: **the interface can ship before any of this**
(§10), because `checkbox` defaults to false. Relocation retires markers; it does not gate the UI.

---

## 10. Staging

Eight steps, in order. The first four are the interface; step 4 is the first checkbox a person can
touch, and steps 5–8 are what make that checkbox honest.

| Step | Deliverable | Exit criterion | Blocked by |
|---|---|---|---|
| 1 | Manifest fields, `loadPlugins({ disabled })`, `plugin_state` + seed discriminator, zero-add-on verify | `verify-server.mjs` loads with every add-on disabled and gets zero plugin tools; the 24 existing packages behave identically with no state rows | nothing |
| 2 | `weather` and `lists` adopt the manifest; `lists` moves its Notion reconciler out of `registerTools` and returns a stop fn | the contract is proven on a shape that is not hello-world | step 1 |
| 3 | Version + `apiVersion` on every package; boot refuses an incompatible one with a message | an out-of-date package fails loudly at boot, not at first use | step 1 |
| 4 | `GET/POST /v1/admin/plugins` (admin-gated, deployment-wide), Settings → Household → Plugins tab, applied as a runtime generation | two checkboxes work end to end, the panel says the enablement is deployment-wide, and an in-flight turn is not interrupted | steps 1–3 |
| 5 | Migration discovery + `(plugin_id, filename)` ledger, `forget` for purge (self-contained §6.1) | a package can create its own table without a core migration, and its rows are keyed so purge can remove them | step 4 |
| 6 | Schema-version record per add-on; boot refuses data written by a newer build | a downgraded image refuses to load instead of corrupting rows | step 5 |
| 7 | `plugin_assets` registered at boot; `table_ownership`; `delete()` on the credential and settings stores; purge sequence | purge reports exactly what it removed and what it could not, and the registry FKs fail loudly if a step was skipped | steps 5–6 |
| 8 | Comments on all 96 tables plus the ~150 non-obvious columns; `describe_table`/`list_tables` return them; the deployed metadata check | a new package's table is documented and owner-declared before its first deploy, and the agent can see what a column means | step 7 |

All eight are done and deployed. Two follow-ups are scheduled but not part of the staging above,
because neither blocks a checkbox:

- **The frontend delivery contract** (step 3 of §6's gap list) shipped with `books` and was proven
  again by `seqta`. It is a static build-time registry: `pluginViews.ts` globs each package's
  `ui/registry.ts`, not a runtime loader, and `frontend/scripts/verify-plugin-ui.mjs` asserts what a
  package's `ui/` may import, that every `ui/` declares itself, and that view types are unique. A
  package owns its view, its rail, and — where the endpoint family is entirely its own — its client
  module and wire types.
- **The event spine's source seam** (pass 10 of §9), which is what let the last core→plugin table
  read go away. A package's source runs exactly when the package is enabled, and the composed list
  is required on `HttpServerDeps` for the same reason `routes` is: a host that forgot it would run
  a silently partial spine.

Step 1 was the interface and needed no package edits, no UI, and no decision about which add-on
ships first. Step 2 is where the contract got tested honestly. Steps 3–4 are the first moment a
person could touch it. Step 5 is what made "table initiation" true, and step 7 is what made
uninstall honest; both were larger than everything before them. Step 8 was pure prose and is
scheduled last because it was the easiest to let rot before anything consumed it.

Nav filtering, route gating and section filtering are all real now. `surfaces.routeFamilies` composes
the plugin route array (`pluginRoutes.ts`), so a disabled package's routes do not answer at all. A
view's menu row is generated from the manifest too. And `surfaces.views[].sections` is consumed:
`lib/habitsSections.ts` reads which sections the enabled add-ons own, so turning off `quotes` removes
the Urge and Quotes tabs instead of leaving two panels whose actions all fail. A persisted tab whose
destination is entirely off renders `DisabledPluginView` rather than an empty pane.

**A persisted tab is the one case a menu row cannot cover**, and it needed its own answer. Tabs are
stored by view type, so a School tab outlives the add-on being switched off: the menu stops offering
the destination, but the open tab is still there and its routes are now 404. Closing it on the
person's behalf is wrong — they may not be the admin who changed the setting, and re-enabling would
not bring the tab back. So the tab renders `DisabledPluginView`: the package's name, the path to
Settings, and the fact that nothing was deleted. The sidebar's rail is hidden for the same reason —
its buttons would post to unmounted routes — and `disabledOwnerOf` is the single question both ask,
so the view and its rail cannot disagree.

Plugin-owned UI (§6, gap 2) is no longer deferred either: `books`, `seqta`, `recipes` and `email` all ship
`ui/`, each declares itself in `ui/registry.ts`, and the shell merges those modules at build time.
The seam is asserted by `frontend/scripts/verify-plugin-ui.mjs`. A package may own a view, its rail,
its endpoint client and — where both halves are its own — the state they share; what it may not do is
reach into core's component tree. A view may also be open once per record: the tab store keys a tab
on `(type, target)` and `summon(type, { target })` is the one action that opens one (`lib/tabIdentity.ts`,
asserted by `frontend/scripts/verify-tab-identity.mjs`). Recipes is the caller. The uninstall half of
§6's gap 5 is step 7; only "delete the directory" stays a deploy operation, so its absence here is a
decision rather than an oversight.

---

## 11. Lifecycle: disable, uninstall, purge

Three operations, and only two of them are reversible. Keeping them distinct is what makes "the data
is still there" a promise rather than a hope.

| Action | Code | Data | Migrations | Ledger | Reversible |
|---|---|---|---|---|---|
| **Disable** | stays on disk, not loaded | untouched | **still applied** | kept | yes — one checkbox, one generation swap |
| **Uninstall** | the directory is removed and the image rebuilt | kept, orphaned | nothing left to apply | kept | re-place the directory and rebuild |
| **Purge** | already gone | destroyed | not applicable | **forgotten** | **no** |

Uninstall is `rm -rf plugins/<id>` plus a deploy, not a UI button — consistent with §6's trust
boundary. It is the operation a person runs rarely and deliberately.

**Disabled packages still get migrated.** This is the non-obvious column and it is deliberate: the
data stays live, so its schema has to keep moving. A table that stops being migrated while its rows
sit there rots into one that cannot be safely re-enabled — the exact failure the "keep the data"
default exists to avoid. `db/migrate.sh` therefore does not consult `plugin_state` at all; the
decision is per file, not per runtime.

**Uninstall needs no special handling.** The files are gone, so nothing is discovered and nothing
runs. The ledger rows stay, which is *why* reinstalling works: the migrations are already recorded as
applied, so they do not re-run against populated tables.

**Purge forgets the ledger.** `db/migrate.sh forget <plugin-id>` deletes a package's rows so a later
install re-runs them against an empty database. That is the one case where "already applied" must be
unlearned, and it is a separate command from the data purge so neither can silently do the other.

### Migrations run at deploy, as the superuser

Not at boot, and not as the app role. `dibbler_app` has no `CREATE` on schema public — verified:

```
has_schema_privilege('dibbler_app','public','CREATE') → false
```

Every migration, core or package, runs through `db/migrate.sh` as `dibbler_admin`, which is also
why a package's DDL is possible at all. Giving the app role DDL rights to move this into the
orchestrator would let any package reshape the schema at runtime, which is the opposite of the
boundary §6 sets. It is also why the deploy pipeline must apply migrations before recreating the
container (a gap observed live: the container boot-looped on `relation "plugin_state" does not exist`
until `db/migrate.sh apply` was run by hand).

Ordering is core first, then packages by directory name, each group in filename order. A package
table may reference `users`, which is core, so core must be current first.

### What makes re-enabling safe

Re-enabling is a generation swap with the row flipped back, so the only real question is whether the
data still matches the code. That is answerable only if a **schema version is recorded per add-on**:

```
data version < package version   →  apply the add-on's pending migrations, then register
data version = package version   →  nothing to do
data version > package version   →  REFUSE to load
```

The third case is the one that gets forgotten. Someone rolls back an image, or restores an older
build, against data written by a newer one. Loading anyway means old code reads new columns,
mis-parses JSON, and corrupts rows quietly. The refusal names the mismatch and the two ways out —
install the newer build, or purge — which is a two-minute fix instead of data loss.

This is nearly free once §6's migration discovery exists: "apply pending migrations" is exactly what
a ledger keyed by `(plugin_id, filename)` provides, and the version is one column beside it.

### Why the purge manifest has to live in the database

The instinct is to declare purge targets in `info`. That works right up until the moment you want to
purge — because the package may have been deleted, and its declaration went with it.

So the declaration is registered as data at boot, the same pattern `0113` already uses for setting
and credential names, and it outlives the package:

```sql
create table plugin_assets (
  plugin_id  text not null,
  kind       text not null check (kind in
               ('table','setting','credential','user_credential','user_integration_setting','file')),
  identifier text not null,
  primary key (plugin_id, kind, identifier)
);
```

`registerPluginKeys` already runs for every loaded package and already writes an `owner` column;
`plugin_assets` is the same idea extended to tables and files, recorded from a new manifest field:

```ts
purge: {
  tables: ['irc_downloads', 'irc_connections'],
  settings: ['irc_server', 'irc_port', 'irc_tls', 'irc_nick', 'irc_channel', …],
  credentials: ['irc_server_password'],
  files: [{ env: 'DIBBLER_IRC_DIR', subdir: '.' }],
}
```

### Purge is a sequence, not a drop

The foreign-key graph makes `drop table` the last step and often an impossible one. The live edges
are:

```
recipes_meals   ← shopping_logs.recipe_id            (add-on → add-on)
goals           ← postmortems.goal_id                (inside one add-on)
irc_downloads   ← book_reading_progress.download_id  (inside one add-on)
```

The third edge used to be the instructive one: `book_reading_progress` was core (it belonged to the
Books view, not the Hardcover add-on) and pointed into `irc_downloads`, which belonged to `library`,
so `irc_downloads` could not be dropped while a core table referenced it. Absorbing the Library into
Books dissolved that edge — both tables are now the same add-on's, and `0120` gives them one
`purge_order` with the referencing row first. The general lesson survives in the rule below: an edge
across the boundary is what makes a purge impossible, and `books` is the example of fixing it by
*joining* the two owners rather than by dropping the constraint.

So purge runs in order, and reports what it could not do:

```
0. refuse if an object outside the package depends on one of its tables
   (agent.v_meal_cost / v_meal_spend depend on recipes_meals) — report the blockers by name
1. delete data rows, child before parent, in table_ownership.purge_order
2. delete credentials      (provider_credentials, user_credentials, user_integration_settings)
3. delete setting values   (orchestrator_settings)
4. delete registry rows    (setting_keys, credential_names, …) — fails if step 2/3 were skipped
5. drop tables             — only where table_ownership.droppable is true
6. db/migrate.sh forget <id> — remove the package's ledger rows
7. delete files            — the add-on's own directories only, never a shared one
```

Step 0 exists because of the agent schema: `agent.v_meal_cost` and `agent.v_meal_spend` are joins onto
the plugin's `recipes_meals`, so a cascade would destroy household-authored work as a side effect of
an admin cleanup. Refusing, and naming what blocked it, is the correct outcome — see below.

Steps 1 and 5 read `table_ownership` (§6, rule 8) rather than re-deriving the foreign-key graph at
runtime. That keeps a schema fact in the schema: when a new FK lands, the migration that adds it also
sets `droppable = false` on the referenced table, and the purge sequence needs no code change to
respect it.

Step 4 is a real safety net rather than a formality: the FKs from `0113` mean the registry cannot be
cleaned up while values still reference it, so a purge that forgot step 2 fails loudly instead of
leaving a registry row nothing can use.

The output should be specific: *"Purged 3 tables, emptied `irc_downloads` (referenced by
`book_reading_progress`), removed 2 credentials and 9 settings, kept 42 downloaded files under
`/app/irc-downloads` — remove them separately."* A partial purge that says so is useful; one that
guesses is not.

### Two store methods this needs

`ProviderCredentialStore` exposes `list`/`resolve`/`set` — **no delete**, and `OrchestratorSettingsStore`
is the same. `userCredentials` and `userIntegrationSettings` already have `delete`.

So purge cannot remove a shared credential or a setting today. Both need `delete(name)`,
admin-only. It is consistent with §12 of `principles.md` rather than in tension with it: these
stores are write-only precisely so a value can never be read back, and deleting a value removes the
capability without ever revealing it.

### Agent-created tables, and why they are the awkward case

`docs/agent-sql.md`'s Block C gives the agent its own `agent` schema, owned by `dibbler_admin`
while `dibbler_agent` holds `USAGE, CREATE`. So the agent can write `create table agent.receipts (…)`
from a `run_sql` call, and it has: the live database has seven such tables and four views.

That is not a plugin-data problem in principle — the agent owns what it made and may `DROP` it — but
it collides with purge in exactly one way, and the collision is real:

```
recipes_meals  ← agent.v_meal_cost.recipe_id      (agent view → plugin table)
recipes_meals  ← agent.v_meal_spend.recipe_id
```

`v_meal_cost` and `v_meal_spend` join the agent's own `meal_ingredient_alloc` / `shopping` rows to
the **plugin's** `recipes_meals`, which is why plugin tables get granted to `dibbler_agent` at all
(`0096_books_agent_grants.sql`, `0100_habits_agent_grants.sql`). Purge of `recipes` therefore cannot
drop its tables without cascading into an agent-authored view — confirmed against the live database:

```
NOTICE: drop cascades to 4 other objects
DETAIL: drop cascades to view agent.v_meal_cost
drop cascades to view agent.v_meal_spend
```

Three rules follow, and the first is the one that decides the feature:

1. **Purge never cascades into `agent`.** A cascade there destroys work the deployment's own agent
   authored, silently, as a side effect of an admin cleanup. Refusing is the correct outcome, and it
   slots into the "report what you could not do" rule already in the sequence.
2. **Refusing is a notification, not a silent partial.** The purge reports the blocking objects by
   name so the person can decide: drop the view (their call, via `run_sql`), or leave the plugin's
   tables in place. That is the "notify the user" half of the question, and it belongs in the purge
   report rather than a prompt — the operation is a deploy-time script, not a dialog.
3. **An agent table that references plugin data is not a plugin asset.** It survives uninstall,
   disable and purge alike, because the agent made it and nothing else knows what it means. It is
   listed in the report so it is not a surprise later.

The reverse — an agent table with a *column* naming a plugin concept but no FK (`agent.shopping`
carries `recipe_id`) — is not a dependency at all. It becomes a dangling id when the plugin goes, and
that is acceptable: `docs/agent-sql.md` C.2 already accepted that agent tables are deployment-scoped
and make no referential claim against core or plugin tables. Worth a note in the purge output, not
worth blocking on.

### The restoration hazard

A backup taken while `github` was installed contains its `user_credentials` and `user_github_settings`
rows. Restore that onto a deployment where the package is gone and:

- the data comes back — `pg_dump` restores tables regardless of who wrote them,
- the migration ledger has no matching entry,
- and nothing is there to read any of it.

Nothing breaks. But `db/schema.sql` and any "ledger matches reality" check will report drift, and the
orphaned rows persist. Purge is the answer to that drift, so the operator-facing check should say
"these tables belong to an add-on that is not installed — reinstall it or purge it" rather than
reporting corruption.

---

## 12. Known deviations

Listed so they are decisions rather than surprises.

- **`email` no longer straddles, and no longer lives here.** The tools, the poll loop, the
  classifier, the applier, the four `/v1/email/classifier` routes, the two tables and the Email view
  are all the Email package's now (§9 pass 12), and the package itself moved out to
  `email` — a linked checkout under `plugins-ext/email`. Its migrations own the two tables
  and their `table_ownership` rows, so an install without the package has no mail tables at all. This was the same shape as `chat-memory` was, and the resolution is the same: the
  half that lived in core moved rather than the checkbox being softened. One consequence is recorded
  honestly below — the Events tab's mail projection is the package's source too, so with Email off the
  spine stops projecting mail and the previously-projected rows stay until the next run prunes them
  (`Email off` is not the same as `mail deleted`).
- **Email leaves four name registrations behind on an install without it.** The package's tables
  and comments are gone from core, but `0128_email_classifier_per_member.sql` still seeds
  `email_classifier_default_prompt` (a setting key), the two per-member names and
  `google_gmail_refresh_token` into the registry tables. Those are *names*, not data or schema: they
  make a `user_integration_settings` write legal, and nothing writes them when the package is absent.
  The package's own `0002` re-claims them idempotently. Removing them from 0128 would mean editing a
  migration that deployments have already run, for a cosmetic gain — so this is recorded rather than
  churned. Worth folding into 0128 if that file is ever touched for another reason.
- **SEQTA moved completely, and the deviation is closed.** The School package (`plugins-ext/seqta`,
  checkout `seqta`) owns the portal, the
  mirror, the public calendar, three loops, eighteen routes, the School view and its rail, its own
  API client and wire types, and one event-spine source. No core module imports the package; the
  spine reaches its staff-email projector through `registerProjectionSources` and runs it only while
  the package is enabled.
- **Vision is core and has no plugin at all**, by a test that does hold: `run_sql`, `read_image`,
  `generate_image` and the Vision feed are referenced from core modules and core views. It is a core
  surface rather than a plugin that forgot to exist — an ingested receipt or scene is an input to the
  canonical record, not an optional connector. Its external providers (an LLM, per-call) are behind
  the same connection registry as chat.
- **`goals`, `quotes` and `postmortems` are sections, not views.** They live inside
  `HabitsWorkspaceView`; `UrgeView` is a presentation over the quotes table and `listGoalsTool`
  left-joins `postmortems`. That shape is now expressed rather than hidden: each package declares the
  sections it owns, the workspace filters its tab strip from the catalogue, and the Habits and Goals
  menu row is generated like any other add-on destination. `postmortems` requires `goals`, so the
  split is refused rather than producing a Postmortem tab whose goal picker is empty.
- **`email` no longer straddles its tab either.** `EmailView` lives in the package's own
  `ui/registry.ts` (now `plugins-ext/email/ui`, reached through the glob), is merged like every other
  package view, and the generic seam renders `DisabledPluginView` for a persisted Email tab whose
  package is off — `App.tsx` no longer has an email branch at all. Its four classifier routes
  are the package's (`routeFamilies: ['email']`), so turning the add-on off removes the tools, stops
  the 5-minute sync, and takes the tab's content with it.
- **`books` is one add-on, and now owns its whole surface.** The package absorbed the Library earlier
  (catalogue, shelf, reading record, download source, one checkbox, one menu row); pass 13 gave it
  the matching code — the six route families, both IRC stores, the shelf projection, the book-file
  helpers and the 6-hour retention sweep. `checkbox: true` therefore means the entire reading
  workspace, which is the honest unit — but an install that only wanted the shelf to work offline
  still has no way to say so, and that is a package-splitting question rather than a gating one.
- **`shopping`'s meal-plan action is gated, not moved.** `ShoppingView` and `MealPlanView` both call
  `generate_shopping_list_from_meal_plan`, which lives in `plugins/recipes`. With recipes off that tool
  is not registered, so `ShoppingView` now asks the catalogue and replaces the button with a sentence
  rather than offering an action that answers "unknown tool". Moving the tool to lists was the
  alternative (it writes `list_items`); gating was chosen because the tool reads the meal plan, which
  is recipes' data, and a core `lists` tool reading another package's table is the dependency this
  whole programme exists to remove. `MealPlanView` needs no gate — it is inside the same package.
- **Mailbox and calendar connections are still core; Notion and IRC no longer are.** `io/gmail`,
  `io/googleCalendar`, `io/hardcover` and `io/github*` and their route families are core modules that
  exist for add-ons — the second half of §1's connector pattern, and the reason `surfaces` cannot yet
  be the whole truth. `io/irc*` moved into Books (pass 13) and `io/notion` into
  `plugins/notion` (pass 14), so those two are settled. `email` remains the odd one: its add-on owns
  the loop, the classifier and the tab, and the Gmail client it resolves is core — which is correct,
  because Gmail is also what the event spine projects mail from. `google` (Gmail calendar sync) is the
  one extraction left, and pass 14 is the shape to copy.
- **Route gating is wired for every package that owns a route.** `composeRoutes`
  (`pluginRoutes.ts`) adds a package's routes only when it loaded, which is why a disabled `books`,
  `email` or `seqta` answers 404 rather than 200. `books` was the last holdout — its six families
  (`/v1/books*`, `/v1/irc-settings`, `/v1/irc-connections*`, `/v1/irc-status`, `/v1/irc-downloads*`) stayed in `CORE_ROUTES`
  while the tables behind them were already the package's, so turning it off left the Books and IRC
  tabs working against routes nobody had loaded. The Books package's `src/routes/index.ts` composes them
  now, with the same mixed admin/member gating and the same paths.
- **The secrets broker is deferred, not dropped, and a sidecar would not fix it.** The `secrets` seam
  (`docs/extensions.md` §4) gives a package only its own declared names, and `seal`/`open` are bound
  to the package id. It does not stop a package that goes looking: `DIBBLER_FIELD_ENCRYPTION_KEY`
  is in the same `process.env`, so a package can build its own cipher. Measured, with a package
  declaring no credentials: it recovered the deployment Brave key from `provider_credentials`. The
  same environment also holds `DIBBLER_APP_PASSWORD`, `DIBBLER_MEMBER_OPS_PASSWORD` and
  `DIBBLER_ADMIN_API_KEY`, so findings 2–4 in `docs/plugin-isolation.md` are reachable too — a
  package can read the secret tables, grant itself admin, and call the admin API.
  The `open()` legacy fallback that turned one of those into a two-line exploit has been removed, and
  the rows converted (`scripts/reseal-legacy.sh`). What remains needs a process boundary, not a
  different vault: a sidecar's credential would be in the same environment, and its client module
  importable from `node_modules`, so it would be granted to exactly the code it was meant to exclude
  — the same failure as 0126's definer door. `docs/plugin-isolation.md` is the plan for the boundary
  that would work, with its costs and the order to build it in.
- **`is_admin` is written through a second Postgres role, not by revoking a column or by RLS.**
  `dibbler_app` is the role every package is handed as `deps.db`, and it used to hold `UPDATE` on all
  of `users` — so `update users set is_admin = true` worked from inside a plugin's tool handler, and
  `is_admin` decides who may administer the deployment and read every member's LLM spend. Three
  designs were measured against the live database before this one was chosen:
  1. **RLS on `users`** breaks the app. Every reader of `users` (26 call sites: `chatMemorySync`,
     `agentRoutineDispatch`, `eventProjection`, `temporal`, `seqta`, `books`, the admin member list)
     runs in `withSystemScope`, which sets no `app.current_user_id`, so a
     `user_id = app_current_user_id()` policy filters every row away — measured: 0 rows visible.
  2. **A permissive policy** does not stop self-promotion. RLS predicates are row-scoped; "read
     everyone, write only yourself" still permits `set is_admin = true` on your own row — measured:
     the promotion succeeded. A policy cannot see columns.
  3. **Revoke + a `SECURITY DEFINER` door** moves the capability without removing it: a package calls
     the same function and promotes itself — measured: succeeded. A door granted to the same role as
     the caller is not a restriction.
  What works is separating the *connection*: `dibbler_app` lost `INSERT`/`UPDATE`/`DELETE` on `users`
  and keeps column-level writes on the four columns the app legitimately changes, while
  `dibbler_member_ops` holds the two privileged columns and the door. the deployment's release checks assert
  every part of that against the live database, including that the door is **not** executable by the
  app role — the check that distinguishes a boundary from a rename. Every role change writes a
  `member_role_audit` row, and the app role cannot rewrite that table.
  The cost, stated: one more deployment secret (`DIBBLER_MEMBER_OPS_PASSWORD`) and a second
  one-connection pool. Rotating it is `scripts/member-role-password.sh`, run by `deploy.sh` on every
  deploy rather than by the migration, because the migration is recorded once and the secret has to
  survive a rotation. A deployment without the secret still lists and renames members; it cannot
  grant admin, and the Users panel says which secret is missing instead of failing obscurely.
- **`seqta` hardcodes one school, and now says so in a way a deployment can change.** The package is
  an adapter for one school's SEQTA portal, which is legitimate; what was not legitimate was that the
  repo presented it as software. `parent.example.school` appeared in four modules and
  `+08:00` stood in for the school's zone, while `docker-compose.yml` documented
  `DIBBLER_SEQTA_BASE_URL`/`DIBBLER_SEQTA_API_PREFIX` that **nothing read**. The resolution draws
  two lines:
  - **Addresses and the school's zone are deployment facts**, resolved in
    `plugins-ext/seqta/src/io/schoolConfig.ts` from `DIBBLER_SEQTA_*`, `DIBBLER_SCHOOL_*`. Changing one
    is a redeploy, the same category as `DIBBLER_PG_HOST` — not an install preference.
  - **`household_timezone` stays the deployment's**, in the database. Nine modules used
    `Australia/Perth` as its fallback; they use `DEFAULT_HOUSEHOLD_TIMEZONE` (`UTC`) from
    `io/orchestratorSettings.ts` instead, and `verify-timezone-defaults.mjs` fails if a regional zone
    is reintroduced as a fallback outside the one adapter file. A regional default is the worst kind:
    right for the person who wrote it, silently wrong for everyone else.
  Two real bugs fell out of doing this rather than being guessed at:
  - An all-day event was stored at `00:00+08:00` and read back through a `start_at >= $1::date`
    filter, which Postgres anchors at the **session** zone. Measured on the live mirror: 10 rows for a
    day that had 12 events on it. The range is now a range of school days, both bounds anchored
    through the school's zone (`verify-school-calendar-range.mjs`).
  - The UI formatted every date in a hardcoded `Australia/Perth`. It now formats in the zone the
    payload reports, because the dates were published in the school's zone and the viewer may be
    anywhere.


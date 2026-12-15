# Extensions and the One Credentials List

*Companion to `docs/modularity.md`. That doc says which parts of Dibbler are the platform and which
are additions. This one says where an install configures an addition, and where its secrets live.*

## The shape, in one table

| Surface | Holds | Who can open it |
|---|---|---|
| **Settings** | the app: members, AI connections, household preferences, Cloudflare Access, plugin enablement — **and every credential's status, in one list** | admins (as today) |
| **Extensions** | one entry per installed package: its toggles, its non-secret settings, its own panel if it needs one, and — for a member-scoped secret — that member's own field | every member; admin-scoped fields greyed out or hidden |

Two surfaces, two questions: "how does this household work?", "what does this add-on do?".

A **household** secret is a deployment fact — bought once, paid for by the deployment, revocable from
outside the app — so it is set where the deployment is administered, in the one list, and an
extension only reports whether it is set. A **member** secret is one person's grant, revocable by that
person, so it is set where that person is: their Extensions entry. Both are in the same list, because
the list's job is inventory — "what does this deployment need from the outside world, and is it
there?" — and that question must be answerable without opening six extensions.

The list therefore has one row per declared credential and two kinds of row:

- **household** — `configured` / `not set`, who consumes it, and a rotate field for an admin;
- **member** — the name, what it is for, who declared it, and **the viewer's own** `connected` /
  `not connected` with a link to the extension that owns the flow.

A count across members ("3 of 5 connected") is deliberately *not* promised yet: `user_credentials`
is RLS-forced and `dibbler_app` has neither `BYPASSRLS` nor a system-scoped policy, so an
all-members read returns zero rows to the app role — verified, not assumed. Getting the count means
a policy or a `security definer` function, which belongs with the `users` RLS pass rather than being
smuggled in under a status line. Recorded as a deviation instead of designed around.

**No member ever needs the admin key to make their own account work, and no admin ever needs to visit
six extensions to find out what is missing.**

---

## 1. Why the credentials list is not inside the extension

SillyTavern's weakness was not that its extensions menu existed. It is that a secret could only be
found by opening the extension that wanted it — so "what do I need to paste before this works?" had
no answer anywhere in the product. An extension that failed to install a field, or installed one for
a name nothing read, looked identical to one that was working.

Dibbler already has the storage for the better answer; it just doesn't use it. Migration `0113`
turned the closed name vocabularies into registry tables (`credential_names`,
`user_credential_names`, `setting_keys`, `user_integration_setting_keys`) and `keyRegistry.ts`
populates them from each package's manifest. But the two surfaces a human touches still read the
TypeScript constants:

- `providerCredentials.list()` builds its rows from a `VALUES` clause over `CREDENTIAL_NAMES`
- `userCredentials.list()` does the same over `USER_CREDENTIAL_NAMES`
- `parseSetCredentialBody()` rejects any name absent from `CREDENTIAL_NAMES`

So a package declaring `hotmail_ics_url` gets no row in the list and a `400` on save, even though the
FK would accept it. **"One big list" is a three-call-site change, not a design change.**

The list's authority becomes the registry table plus `key_consumers` (below).

**Listed** means every row in `credential_names` / `user_credential_names` — whatever package
registered it. That is the "nothing declared may be invisible" half of the rule: if a package declares
a secret, it appears here, and a leftover value from a package whose directory was deleted is still
findable so it can be removed.

**Writable** is the narrower question, and it depends on consumers: a shared secret may be set
while some installed package consumes it (or it is core-owned). A name nothing consumes is listed with
an empty *used by* column and refused on write, with a message saying why. That distinction is what
keeps the two failure modes apart — an invisible secret, and a secret nothing reads.

---

## 2. The declaration is the single source

Today a package declares names as four bare string arrays:

```ts
settingKeys: ['demo_widget_size', ...],
credentialNames: ['demo_api_key'],
userCredentialNames: ['github_token'],
```

That is enough to satisfy a foreign key and nothing else. It cannot say what
`demo_widget_size` *is*, whether it is required, whether a member may see it, or where to
get the API key. Two lists would be worse than one — a name could be registered and unlabelled, or
labelled and unregistered.

So the four arrays are replaced by one declaration. `kind` decides which registry the name lands in;
`scope` decides which store; `internal` means registered and machine-written, with no input drawn.

```ts
export const info = {
  id: 'demo',
  // ...
  config: [
    { key: 'demo_api_key', kind: 'secret', scope: 'household', required: false,
      label: 'Demo API token', help: 'example.com → Settings → API' },

    { key: 'demo_region', kind: 'text', scope: 'household',
      label: 'Region', default: 'home' },

    { key: 'demo_tls', kind: 'toggle', scope: 'household', label: 'Use TLS', default: true },
  ],
};
```

And where a package writes a value itself, the same list carries it with no field — this is
`plugins/calendar`:

```ts
export const info = {
  id: 'calendar',
  config: [
    { key: 'google_calendar_client_id', kind: 'text', scope: 'household',
      label: 'Google OAuth client id' },
    { key: 'google_calendar_client_secret', kind: 'secret', scope: 'household',
      label: 'Google OAuth client secret' },
    // Written by the sync loop, never by a person. Registered so the FK accepts it.
    { key: 'google_calendar_sync_token', kind: 'internal', scope: 'member' },
  ],
};
```

Rules that make it one source rather than a richer duplicate:

- **Every registered name appears exactly once**, in `config`. There is no second array to drift.
  `kind: 'internal'` is how a machine-written key satisfies "declare what you own" without claiming
  a form field.
- **`internal` is not invisible.** It is listed in its Extensions entry as a row marked "managed
  automatically", with which package writes it. Declared-but-never-rendered was the old failure; this
  is declared-and-labelled-as-not-yours.
- **`kind` and `scope` pick one of four stores**, and nothing else does:

  | | `household` | `member` |
  |---|---|---|
  | `secret` | `credential_names` → `provider_credentials` | `user_credential_names` → `user_credentials` |
  | `text` / `toggle` / `number` / `internal` | `setting_keys` → `orchestrator_settings` | `user_integration_setting_keys` → `user_integration_settings` |

  That is exactly the four tables `0113` created, so this derivation replaces the four arrays without
  a new store — `keyRegistry.ts` owns the mapping and nothing else may know it.
- **`default` is a fallback, not a seed.** A toggle with `default: true` reads as true when no row
  exists. It never writes a row at boot, so "unset" stays distinguishable from "set to the default".
- **`required` is about the package working, not about saving.** It drives the Extensions status line
  and nothing else — a required secret that is unset does not block saving the rest of the form.
- **`write` appears only on a `member` `secret`** (`'form'` or `'custom'`, §9). A shared secret is
  always written by an admin through the central list; a member setting is always a form.
- **A name in `config` that is a core-owned name is a declaration error.** `household_timezone` is
  read by many packages and owned by none; declaring it would claim a name whose lifetime is not the
  package's. The reverse mistake is the one already in the repo: `ntfy_topic` is read by `temporal`
  and `seqta` without either declaring it, which is how a purge can disable a package that never
  appears in the dependency graph (§3).

### Why a portfolio-wide sweep rather than a gradual migration

Because the alternative is a period where both are true. Every package here is ours, the loader
validates `info` strictly against a known field list, and `KNOWN_INFO_FIELDS` is a single `Set`. One
commit converts 25 packages, `keyRegistry.ts`, the loader validation and the four registry writers;
`verify-key-registry.mjs` proves the derivation against a fake pool without touching Postgres. A
half-migrated format would need "does this name appear in the old array or the new one" logic in a
module whose whole virtue is that it has none.

---

## 3. `key_consumers`: who a name is for

`credential_names` has `PRIMARY KEY (name)` and `provider_credentials.name` has a FK onto it. A FK
needs the referenced columns unique on their own, so that primary key cannot be widened to
`(name, owner)` — the one-to-many would cost the typo-fails-loudly property the registry exists for.

A separate table, no FK:

```sql
create table key_consumers (
  kind          text not null check (kind in
                  ('setting','credential','user_credential','user_integration_setting')),
  name          text not null,
  plugin_id     text not null,   -- a package id, or the literal 'core'
  first_seen_at timestamptz not null default now(),
  primary key (kind, name, plugin_id)
);
```

`plugin_id = 'core'` is load-bearing. Core itself reads two names that a *package* declares, and
those are the rows that stop a purge from taking the platform down with it:

| name | declared by | also read by |
|---|---|---|
| `google_calendar_client_secret` | `calendar` | **core** (`userIntegrations`, `userIntegrationRoutes`) — email's Gmail grant depends on it |
| `google_calendar_client_id` | `calendar` | core, same, plus `adminSettingsIo` |

Without those rows, a `calendar` purge that listed the OAuth client would delete the one the Gmail
connector needs, and every member's mail sync would stop. `calendar` declares no `purge` block today,
so this is the same latent trap as `ntfy_topic` rather than a live deletion — which is exactly why the
consumer table has to exist before the next package adds one.

The package-to-package case is the one that already reads that way on paper:
`ntfy_topic` is declared by `notifications` and resolved by `temporal` and `seqta`, neither of which
declares it. Three consumer rows, one value.

Registration is declaration-driven and **idempotent per load**: for each package, delete the consumer
rows it no longer declares and insert the ones it does, in the same transaction as the registry
write. A dropped declaration therefore reconciles, exactly as `assetRegistry` already does for purge
assets. `owner` on the registry table is reconciled too — it currently says `lists` for
`notion_token` because `on conflict do nothing` preserves the first claim forever. `owner` becomes
"the package that introduced it", updated on every load, and pure display; `key_consumers` is the
authority.

Reconciliation has one blind spot worth naming: a package whose directory is **deleted without a
purge** never loads again, so nothing removes its consumer rows and its secrets stay locked forever.
That is the safe direction — a kept value, not a lost one — but it means "remove the directory" is
not a complete uninstall. Purge is, and the deployed check that lists a package's recorded assets is
what makes the difference visible before the directory goes.

### How a package declares a name it does not own

`consumes: [{ kind, name }]` on `info`, until `config:` (§2) replaces the whole set of arrays. It is
what `temporal` and `seqta` use for `ntfy_topic`:

```ts
consumes: [{ kind: 'credential', name: 'ntfy_topic' }],
```

It is not a permission — resolving a shared secret is already open to any package — it is a
declaration of a read, and it exists because an undeclared read is invisible to the purge. That is
exactly how `ntfy_topic` could have been deleted out from under Temporal's alarm loop.

Core's own consumer rows are registered once at boot from a constant list in core, not from a
package.

### Purge, restated

```
for each declared asset (kind, name) this package owns:
  delete from key_consumers where kind, name, plugin_id = self
  survivors := select plugin_id from key_consumers where kind, name
  if survivors is empty:
      delete the value            (provider_credentials / user_credentials / settings)
      delete the registry row
      report  credentialsDeleted / settingsDeleted
  else:
      reconcile owner to a survivor if it still names the purging package
      report  valuesKept: { kind, name, usedBy: survivors }
```

Two consequences that need no extra rule:

- **A disabled package still counts.** `registerPluginKeys` already runs before the disable branch,
  deliberately, so a disabled consumer's rows exist.
- **The dry run reports `valuesKept`.** A kept value is stated, not inferred from the absence of a
  deletion.

`PurgeReport` gains `valuesKept: { kind: string; name: string; usedBy: string[] }[]`, rendered by
`formatPurgeReport` and asserted by `verify-plugin-purge.mjs`.

---

## 4. Secrets as capabilities, not data

`PluginDeps.cipher` is gone. Every package held a `FieldCipher`, which can decrypt any column in the
database — `provider_credentials`, `user_credentials`, another package's session cookie — because the
cipher takes no identity and asks no questions. `PluginDeps` and `PluginHostDeps` are now separate
types: the host holds the cipher, each package receives a capability bound to its own id and
declaration (`orchestrator/pluginSecrets.ts`).

```ts
secrets: {
  /** A shared credential THIS package declared. Any other name throws. */
  resolve(name: string, envFallback?: string): Promise<string | undefined>;
  /** A per-member credential this package declared, on the caller's own scoped session. */
  userCredential(session: DbSession, name: string): Promise<string | undefined>;
  /** This package's own at-rest storage, sealed to its id. */
  seal(plaintext: string): string;
  open(ciphertext: string): string;
  declares(name: string): boolean;
}
```

`seal` writes `v2.<base64>` with the package id as AES-GCM additional authenticated data. `decrypt`
refuses a `v2.` value with a message naming `open()`.

`open` used to accept a *legacy* value too, so a SEQTA session cookie written before sealing survived
the deploy that introduced it. That fallback skipped the AAD check, which made `open` a general
decryptor: measured against the live database, a package declaring no credentials recovered the
household Brave key from `provider_credentials`. It is removed; the rows were converted by
`orchestrator/src/scripts/resealLegacy.ts` (run by `scripts/deploy.sh` between migrations and the
container recreate), and `open` now refuses a legacy value with a message naming that script.

**Deployment infrastructure is the one exception**, and it is an explicit five-name list rather than
"everything in `CREDENTIAL_NAMES`": the model and embedding keys are resolved by core to build a
provider on a package's behalf, so refusing them would break the email classifier's OpenRouter
decision model. A package grant (`demo_api_key`, `brave_api_key`, `cozi_ics_url`) is still
refused unless declared — that is the wandering this stops.

| package | before | after |
|---|---|---|
| `seqta` | `cipher.encrypt` its own session cookie | `secrets.seal/open`, bound to the package id |
| `github` | decrypted core's `user_credentials` | `secrets.userCredential(session, 'github_token')` |
| `document-ingestion` | `cipher.encrypt` into `unstructured_notes` | `secrets.seal`, still its own table |
| `email` | held the deployment store, never called it | holds nothing; passes `secrets` to its classifier |
| `web`, `calendar`, `notifications`, `temporal` | `deps.credentials.resolve` | `deps.secrets.resolve` |
What this buys: `web` asking for `notion_token` is a thrown error naming the declaration that is
missing, and one package's sealed ciphertext is meaningless to another. What it does **not** buy, and
is recorded so it is not re-derived later: a hostile package can read
`DIBBLER_FIELD_ENCRYPTION_KEY` from `process.env` and build its own cipher. This tier makes secrets
safe from accidents and wanderings, not from intent. The broker clause in `docs/modularity.md` §12 is
what closes that, by never letting the key reach a package at all — deferred, not forgotten.

---

## 5. The Extensions tab

A first-class tab type, not a drawer and not a Settings section.

- **Reached from the app menu**, as the Extensions row under System. Opening it summons the single
  `extensions` tab; choosing it again focuses that one. It has no separate glyph in the tab bar, so
  the menu stays the one inventory of destinations.
- **Available to every member.** It cannot live inside `AdminSettingsPage`, which is a gate — and it
  does not need to, because the answer to "does this add-on work, and what does it need" is not a
  secret.
- **One entry per installed package**, collapsed, in the package's own name, with a status line:

  ```
  ▸ Demo                                   Needs attention — API token not set
  ▸ Email                                  Working — 6 tools, sync every 5 min
  ▸ Notifications                          Off — turned off by an admin
  ```

  The status line is derived from the catalogue plus declared-`required` status, which is the only
  reason `required` exists as a field: it turns a silent `log.info` into a sentence. (Today `web`
  registers zero tools without a Brave key and the only trace is a log line.)
- **Disabled packages stay listed**, greyed, with the reason. `DisabledPluginView` already taught
  this: a persisted tab that vanished reads as a bug.
- **The entry reports the package's fields, by scope, and edits only the caller's own.** A household
  `text` / `toggle` / `number` shows its current value and is read-only here: household config is
  changed on the surface that owns it, where it can draw the right control (a member picker, a
  decision-model select) and run its own validation — a Settings panel, the package's own view, or
  the package's `ExtensionPanel` immediately below. A **shared secret** renders a read-only
  `configured` / `not set` with a link to Settings → Credentials — it is set where the deployment is
  administered, and the extension points at it rather than holding a second copy of the form. A
  **member secret** renders an input for the caller's own value (§9 decides whether via a generic
  field or the package's flow), because it is that person's grant and `AdminSettingsPage` is not
  their door.
- **An `internal` field renders as a labelled row**, "managed automatically by <package>", with no
  input. Declared and invisible was the old failure; declared and marked not-yours is this one.
- **Fields can be greyed or hidden by the package's own declaration**, not by an install setting —
  "members should not change this" is a property of the field, not of the deployment:
  `{ kind: 'text', scope: 'household', memberVisible: 'hidden' | 'readonly' }`. Default `readonly`,
  because a hidden field that exists produces "where do I set this?" support questions. The same
  flag works on a member field when the package's own panel owns the control: the entry draws the
  panel instead of a read-only copy of an 8,799-character prompt or a UUID-shaped model id. There is
  no member-facing write for an install field at all, so for household fields the flag only decides
  whether the row is shown; the surface that owns the value decides who may change it (the Settings
  panels are admin-gated; a package's own panel may be member-writable when its household values are
  non-secret, while a package's own view follows that package's access rules).
- **A package may ship a panel** for what a form cannot express: `plugins/<id>/ui/ExtensionPanel.tsx`,
  declared in the package's `ui/registry.ts` and exposed as `pluginExtensionPanel(id)`. Named
  connections, a classifier's long prompt and model select, a "Test connection" button, a preview. A
  panel is bounded to its own package's routes and its own declared names, so it cannot render a
  field that saves nowhere — and if it wants a secret field it must still point at the central list
  rather than collecting one. When the panel owns a member field, the manifest hides that row
  (`memberVisible: 'hidden'`) so the catalogue does not draw a second, read-only copy.

The tab renders from `GET /v1/extensions` — a member-facing route, new, distinct from `/v1/plugins`
(which stays the menu's contract, view types only) because it carries labels, help text and
configured status. A secret's value never leaves it: a shared secret reports `configured`, and a
member secret reports the caller's own `connected` state. A non-secret household value is returned,
because it is not a secret and a read-only row that cannot say what it currently is would be a row
of question marks.

Writes reuse the existing doors rather than inventing a generic one:

| field | surface | write |
|---|---|---|
| household `secret` | Settings → Credentials | `POST /v1/admin/credentials` (admin key, as today) |
| household `text` / `toggle` / `number` | the surface that owns the field — a Settings panel, the package's own view, or its Extensions panel | that surface's existing admin or package route; there is no generic household-setting writer |
| member `text` / `toggle` / `number` | the package's own panel or view (the catalogue row is `memberVisible: 'hidden'` when the panel owns it) | that surface's existing per-member route; the caller's own row in `user_integration_settings` |
| member `secret` where `write: 'form'` | Extensions entry, or My settings | `PUT /v1/me/credentials/:name`, gated on a declared member `secret` with `write: 'form'` in an **enabled** package |
| member `secret` where `write: 'custom'` | the package's own flow | Notion's token is validated against Notion's API before it is stored, and GitHub's is exchanged for a login. A generic form must not be able to bypass that. Such a field renders a link to the flow until the package ships a panel that hosts it. |

There is deliberately no generic household-setting route. The fields that would use one already have
a door that validates them and draws the control they need — a member picker for a calendar owner, a
decision-model select for a classifier, a package-specific form. A generic
`text` / `toggle` / `number` writer would be a second, weaker door to the same key: it cannot enforce
a port range or resolve an id, and two writers for one value is the drift the `key_consumers`
registry exists to prevent. When a package needs a form nobody else can express, it ships
`ExtensionPanel.tsx` and its own route, as a package can.

`PUT /v1/me/credentials/:name` exists because some member credentials want a plain form and others
need a flow; without it, every package would ship a panel just to accept a token.
It accepts only names the registry knows, only for the caller, and only when a consumer row exists
and the owning package is enabled — so turning Notion off takes its token door with it.

---

## 6. Failure is skip-and-report, with a banner

Split by ownership, because the two answer different questions:

| | our packages | a stranger's package |
|---|---|---|
| **build** | fail — our CI finding our bug | n/a |
| **load** | skip, log, report | skip, log, report |
| **tool call** | throw, contained | throw, contained |

The loader already degrades: a bad manifest, a missing `registerTools`, an `apiVersion` mismatch, a
downgrade refusal, a throwing `registerRoutes` or `startBackgroundJobs` or module body are each
logged and reported through `DiscoveredPlugin.error`. `verify-server.mjs` asserts a broken plugin is
skipped, not fatal. Only missing core env aborts the boot.

What is missing is **visibility**. The only place a load failure appears is Settings → Plugins,
admin-gated and behind an unlock, so a member whose Email tab vanished has no idea why. Add a
non-modal banner (the shape `BackupWarningModal` already is): the package's name, one line of reason,
a link to its Extensions entry.

Undeclared-name resolution is checked in two places, each where it is strongest:

- **our packages:** `verify-plugin-config.mjs` scans each `plugins/*/src` for
  `credentials.resolve('x'`, `settings.get('x'`, and `userCredentials.get(…, 'x'` and diffs them
  against that package's `config`. A comment mentioning a name is not a resolve, so the scan strips
  comment lines before matching. Fails the build.
- **a stranger's package:** a thrown capability error on the call, naming the undeclared name and
  the manifest field it belongs in. Contained to that package's tool.

`temporal` and `seqta` declare `ntfy_topic` as part of this pass. Neither declares a `purge` block
today, so nothing is broken right now — but the natural next edit (`purge: { credentials:
['ntfy_topic'] }` on notifications) would silently disable Temporal's alarms, and today nothing
would catch it.

---

## 7. Rules this adds

Appended to `docs/modularity.md` §6 rather than restated, so there is one copy:

> **A declaration is the single source for a secret.** The name, its kind, its scope, whether it is
> required, its label and its help are the manifest's. The credentials list renders declarations; it
> never holds a second copy. Nothing is settable that no installed package declares, and nothing a
> package declares is invisible.

> **Secrets are capabilities, not data.** A package resolves only names it declared, and seals only
> to its own id. This is a boundary against accidents and wandering — not against intent, because the
> key is in the package's own environment. `docs/plugin-isolation.md` is the plan for the boundary
> that would hold against intent, and the measurements that say why it is needed.

> **A shared name is not owned by its first claimant.** `key_consumers` records every package that
> declares a name and `core` for the platform itself. A value is deleted only when the last consumer
> goes, and a declared name is writable only while a consumer exists.

> **A package configures nothing outside its own names.** It may shape its UI, tools, routes, jobs and
> tables freely; it may not add a field for a name it does not declare, and it may not read one.

The freedom side is unchanged on purpose. Every constraint above is about irreversibility and shared
secrets; none is about expressiveness. That is the spectrum: unbounded surface, bounded damage.

---

## 8. Build order

Each row is one commit that leaves `npm run verify` green. Rows 1 and 2 have landed; the rest are as
designed, with one addition the first pass needed: a `consumes` array on `info`, because `config:`
(§2) does not exist yet and a package that *reads* a name declared elsewhere had no way to say so.

| # | Work | Proves |
|---|---|---|
| 1 ✅ | `0125_key_consumers.sql` (+ `provider_credentials.label`); consumer registration, reconciliation and owner correction in `keyRegistry.ts`; purge keeps a value while a consumer survives; `valuesKept` in `PurgeReport` and `formatPurgeReport`; core's own consumer rows; `temporal` + `seqta` declare `consumes: [{ kind: 'credential', name: 'ntfy_topic' }]`; the deployment's release checks assert the OAuth pair's core consumer and that `dibbler_app` has no `CREATE` | a shared secret survives a sibling's purge, and a package cannot destroy core |
| 2 ✅ | Registry-driven `providerCredentials.list()`, `userCredentials.list()`, `isWritable()` and `parseSetCredentialBody` (shape only — declared-ness is a database question); `CredentialsPanel` shows name / status / label / used-by | "one big list" is true for every package, not just ours; a name nothing consumes is refused on write |
| 3 ✅ | `config:` declarations replace the four name arrays across the 10 packages that have names, `pluginConfig.ts` derives the four registries and the purge lists from it, the loader validates it and refuses a package mixing both formats, `verify-plugin-config.mjs` fails the build on an undeclared resolve | one declaration, enforced statically |
| 4 ✅ | The Extensions tab: `TabType 'extensions'`, the Extensions row under System in the app menu, `ExtensionsView`, per-package entries ordered attention-first with a derived status line, core-rendered fields, a `configured / not set` pointer to Settings for shared secrets, `PUT /v1/me/credentials/:name` with its four gates, `GET /v1/extensions`, `pluginExtensionPanel(id)`; `verify-extensions.mjs` | the surface you asked for |
| 5 ✅ | `PluginDeps.cipher` gone (`PluginDeps` and `PluginHostDeps` are now distinct types); `orchestrator/pluginSecrets.ts` binds each package to its own declaration; `v2` AAD sealing in `fieldCipher.ts`; all seven call sites migrated, and `email` stopped holding the deployment store it never used | secrets become capabilities, and a package can no longer decrypt anything it did not declare |
| 6 ✅ | `0126_member_role_separation.sh`: a second Postgres role (`dibbler_member_ops`) holds `is_admin`/`private_sections`, `dibbler_app` keeps only the four columns the app writes, and `app_member_apply_role` writes the flags with an audit row. the deployment's release checks assert all of it, including that the door is not executable by the app role. RLS was measured and rejected — see `modularity.md` §12 | core's members cannot be escalated from application code |


Pass 6 is deliberately last and alone: it touches every system-scoped reader of `users`
(`chatMemorySync`, `agentRoutineDispatch`, `listMembersTool`, `eventProjection`, `users.ts`,
`chatImages`, `chatTurns`, `chatSessions`, `connections/test`, `decisionModelsRoutes`, `booksIRC`,
`setListSharesTool`), and a mistake there is an outage rather than a bad panel.

**Not in this programme:** Shopping, the Habits/Quotes/Postmortems consolidation, packaging the
Google connector family, and the secrets broker. Each has a separate reason and is recorded where it
belongs.

---

## 9. The one decision left open

**Does a member secret get a plain field, or does every member secret come with a panel?**

`write` is a declaration field:

- `write: 'form'` — core renders a password input in that member's Extensions entry and saves via
  `PUT /v1/me/credentials/:name`. Requires the new route, gated on a declared member `secret` with
  `write: 'form'` in an **enabled** package.
- `write: 'custom'` — the package's own flow. Notion validates a token against Notion's API before
  storing it; GitHub exchanges one for a login. A generic form cannot do either, and must not be able
  to pretend it did.

`'custom'` exists either way, because those two flows cannot be generalised. The question is whether
everything else gets `'form'`.

The case for `'form'`: it is the difference between a package author adding one line to a manifest and
writing a whole UI, which is exactly the friction that made ST's secrets awkward. Most credentials
genuinely are "paste a token".

The case against: a field that saves an untested token is how people end up with `configured` and a
broken extension, and the panel is the natural place for the "Test" button that fixes it. A stricter
version of `'form'` could carry an optional `verify` (a route to probe after saving) and be honest
about which of the two it is.

**Recommendation:** `'form'` with optional `verify`, because the alternative punishes every simple
token to protect two complex ones. The list's status column already distinguishes `configured` from
`working` for the deployment case; member secrets deserve the same distinction, and `verify` gives it
without requiring UI.

Everything else in this doc is settled. Shared secrets are not part of this question: they live in
Settings → Credentials, in the one list, and an Extensions entry only reports whether they are set.

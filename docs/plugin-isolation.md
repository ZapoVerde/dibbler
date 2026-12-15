# Plugin Isolation: What Would Have to Change, and Whether It's Worth It

*Companion to `docs/extensions.md` §4 (the secrets seam) and `docs/modularity.md` §12 (known
deviations). This doc is a plan, not a description. Nothing in it is built.*

## The problem, measured

Five findings, all against the live deployment, none of them theoretical.

A package runs in the same Node process as core and is handed `deps`. From inside a tool handler:

| # | What a package can do | Measured |
|---|---|---|
| 1 | Read `DIBBLER_FIELD_ENCRYPTION_KEY` from `process.env`, reimplement the AES-GCM envelope, decrypt `provider_credentials` | recovered `brave_api_key` (31 chars) |
| 2 | Read `DIBBLER_APP_PASSWORD` and open its **own** pool as `dibbler_app` | 16 rows from `provider_credentials` |
| 3 | Read `DIBBLER_MEMBER_OPS_PASSWORD` and open its own pool as `dibbler_member_ops` | `is_admin` escalation succeeded |
| 4 | Read `DIBBLER_ADMIN_API_KEY` and call the admin API with it | `GET /v1/admin/users` → 200 |
| 5 | Delete a variable from `process.env` — does it help? | hidden from `process.env`, still in `/proc/self/environ` |

So `dibbler_app`'s grants, the 0126 role split, and the admin gate are **all bypassed by one fact**:
the secrets they protect are in the environment of the process that runs stranger's code.

Findings 1 and 2 are closed or closable. Findings 3, 4 and 5 are not, in one process.

### What #1 was, and why it mattered

`open()` accepted a legacy `encrypt()` value so a SEQTA session cookie written before sealing
survived one deploy. That fallback **skipped the AAD check entirely**, so `open()` was a general
decryptor: any package could hand it ciphertext from any table and get plaintext. It is the one
finding that was a bug rather than an architectural limit, and it is fixed (below).

### Correcting two claims made while designing this

Recorded because both were stated confidently and both were wrong, and the next person will otherwise
re-derive them:

- **"Revoking `SELECT` on the secret tables wouldn't help — a package reconnects as the same role."**
  Wrong. Reconnecting as `dibbler_app` when `dibbler_app` has no grant gets nothing. Revoking does
  work against a same-role reconnect; it only fails against a *different* role whose password is also
  in the environment (finding 3).
- **"A secrets sidecar is the fix."** Wrong in one process. Whatever credential core uses to reach
  the sidecar is in the same environment, and whatever client module it uses is importable from
  `node_modules`. A sidecar granted to the orchestrator is callable by everything inside the
  orchestrator — the same failure as 0126's definer door. It buys blast radius, not a boundary.

## What has been done

- **`open()` refuses legacy values** (`orchestrator/src/io/fieldCipher.ts`), with a message naming
  the migration script. Finding 1 closed.
- **`orchestrator/src/scripts/resealLegacy.ts`** + `scripts/reseal-legacy.sh`: converts every legacy
  row to `v2.` with the owning package's AAD. Ran against the live database: 1 SEQTA session and 2
  notes (4 columns) converted; SEQTA still reads its session afterwards.
- **`scripts/deploy.sh` runs the re-seal between migrations and the container recreate.** Order is
  load-bearing: the new image refuses legacy values, so if this ran after the recreate the new process
  would boot on unreadable rows.

One lesson worth keeping from that script: its first version read through the app role, and because
both tables are RLS-forced and `withSystemScope` sets no `app.current_user_id`, it saw **zero rows and
reported "nothing to do"** against five legacy values. It now requires the superuser password and
fails closed without it. A migration that converts nothing is worse than one that errors.

## What has *not* been done, and why not

**Revoking `SELECT` on `provider_credentials` / `user_credentials` from `dibbler_app`.** It would
close finding 2, and it is the right thing to do eventually — but core reads those tables through the
same app role, so every read has to move behind a `SECURITY DEFINER` function first, and
`user_credentials` is RLS-forced (a definer function owned by the superuser bypasses RLS, so it would
have to re-implement the per-member check by hand). That is a pass of its own, not a cheap change,
and it closes the *smaller* of the two remaining holes.

**Delegation-shaped `secrets`** (`with(name, value => …)` instead of `resolve(name) → value`). It
changes no security property today. Its value is that it stops the future fix being blocked: as long
as a caller receives plaintext, the caller must be trusted with it, and the transport can never move
without rewriting every call site. Worth doing before there are third-party packages.

## The plan: one plugin-host child process

**Not one process per package.** The threat that matters is *a stranger's package damaging core*, not
*a package reading a package*. One child holding all packages gets the property that counts for a
fraction of the work. Per-package isolation is a later refinement if ever needed.

```
┌─────────────────────────────┐        ┌──────────────────────────────┐
│ core (the only process with │  IPC   │ plugin host                  │
│ the field key, the admin    │◄──────►│  all packages, loaded here    │
│ key, the DB passwords)      │  JSON  │  curated env: NO secrets      │
└─────────────────────────────┘        └──────────────────────────────┘
```

Three properties follow from the env being curated at `fork()`:

1. the field key is not in the child, so `open()`/`seal()` must become IPC calls to core;
2. the database passwords are not in the child, so `ctx.db` must go through core;
3. the admin key is not in the child, so a package cannot act as admin.

A hostile package in the child can then only do what the protocol exposes. That is a boundary, and it
is the only shape that produces one.

### Step 1 — the protocol (no behaviour change)

Define `PluginHostRequest` / `PluginHostResponse`: a small closed verb set, not a general RPC.

```
tool.invoke   { toolName, args, userId }        → result
db.query      { sql, params }                   → rows        (on the caller's open transaction)
secrets.resolve { name }                        → value        (checked against this package's declaration)
secrets.seal  { plaintext } / open { ciphertext } → value
log           { level, message }                → void
```

Every verb is answered by core, which already has the declaration set per package. `secrets.resolve`
keeps working exactly as today, including the declared-name refusal — it just crosses a socket.

**Acceptance:** the protocol exists and is unit-tested against a fake, with no plugin using it.

### Step 2 — the DB proxy, which is the hard part

Today a tool runs as:

```ts
db.withUserScope(userId, session => handler(args, { userId, db: session }))
```

That session is an open transaction with `app.current_user_id` set. It cannot be sent to another
process, so the child gets a proxy: `db.query(sql, params)` is forwarded and executed **on the open
transaction** in core.

This preserves RLS and transaction semantics exactly. The child can still run raw SQL — it always
could, and `ctx.db` is a deliberate part of the contract — so this step changes *where* the SQL runs,
not *what* it may run.

**Acceptance:** `ctx.db.query` round-trips for the 23 packages and 127 call sites, and a multi-statement
handler sees its own writes (i.e. the transaction is genuinely shared, not one-per-query).

### Step 3 — the event seam, the one real design decision

`notifyListItemChanged` is synchronous and in-process, and `plugins/lists` calls it **inside the write
transaction**, before commit. `plugins/notion` subscribes and mirrors.

Cross-process, the subscriber is in a different process and the notification arrives after commit —
which means the mirror must read the row itself rather than receive it. That is a real behavioural
change in the seam that was built to decouple packages, and it needs a decision:

- **publish after commit** (atomic enough for a mirror; a crash between commit and publish loses one
  mirror update, which the 30s reconcile pass already repairs), or
- **an outbox table** (fully durable, more machinery), or
- **keep the subscriber in core** (simplest, and it validates the "core owns the seam" rule, but it
  means Notion's mirror logic lives in core again — which is what the extraction removed).

Recommendation: publish after commit. `plugins/notion` already has a reconcile loop that repairs
missed changes, so the failure mode is already covered.

**Acceptance:** a list write still produces a Notion mirror row, and a subscriber that throws still
cannot fail the write.

### Step 4 — routes, jobs and views go with the package

5 packages serve HTTP, 12 start timers, 6 contribute a view. If those stay in core, those packages are
half-isolated and the claim is false. Routes and jobs move into the child (the parent proxies the HTTP
request); views already cross a build-time seam and are unaffected.

**Acceptance:** turning off a package still 404s its routes, and a package's timer fires from the
child.

### Step 5 — remove the fallback and prove it

Once the child has no secrets in its env, findings 1–4 stop being reachable. Then:

- delete `cipher` from the child's environment by construction and assert it in a verify that loads a
  real probe package (the shape of `verify-deps-seam.mjs`);
- add a check that `/proc/<child>/environ` contains no `DIBBLER_*_PASSWORD`, `*_KEY` or admin key;
- keep the deployment's release checks asserting the role grants, since they still matter for defence in depth.

**Acceptance:** the probe plugin from this doc's opening table returns nothing for all five rows.

## Cost, from the measurements

| | |
|---|---|
| packages | 26, ~131 tool definitions |
| `deps.db` call sites | 23 files, 127 `ctx.db.query` |
| packages with routes / jobs / views | 5 / 12 / 6 |
| memory | bare node 47MB here; one extra child ≈ 90–140MB against a 9.8GB limit |
| latency | IPC round trip is sub-millisecond; every tool already awaits an LLM call measured in seconds |

The memory and latency costs are not the obstacle. **The authoring cost is.** Plugins were given
`deps.db` and `ctx.db` precisely to make writing one pleasant. Isolation makes them IPC clients: every
handler becomes async-over-a-socket, `ctx.db` becomes a proxy, the event seam becomes messaging.

That is the trade, stated plainly: **this buys a real security property by spending authoring
simplicity** — the exact tension the whole modularity programme started from, where ST's plugins are
pleasant to write *because* they run in-process with full access.

## When to do it, and when not to

**Do it before there are third-party packages.** Today the packages are 26 codebases we wrote and can
change freely; the seams can move. In a year they are an API, and the seams cannot move without
breaking strangers.

**Do not do it to stop a hostile package today.** A hostile package already has `deps.db`, its own
routes, and an LLM's worth of time. Secrets are one of several things it could take, and findings 3
and 4 mean it takes the bigger ones anyway. Isolation is the only fix for those — but the package
population that makes it necessary does not exist yet.

## The order I would do it in, if asked

1. **Now-ish, cheap:** revoke `SELECT` on the two secret tables behind a `SECURITY DEFINER` store.
   Closes finding 2. Its own pass; touches `providerCredentials` and `userCredentials` and their five
   readers.
2. **Before third-party packages:** delegation-shaped `secrets`, so step 3 below is not blocked by
   13 call sites.
3. **When a package you did not write is plausible:** steps 1–5 above, in that order, each landing
   green on its own.

Not a rewrite. Five passes, each with an acceptance test that says what would be false if it were
wrong.

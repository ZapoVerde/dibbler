# Dibbler — Agent SQL Autonomy

*Design doc. Block A is the only part authorized for implementation; B–E are sequenced.
Read alongside `docs/principles.md` (§1 canonical record, §4 server-side scoping, §12
secrets) and `docs/verification.md` (the two-tier verification split).*

## Objective

Let the agent read, query, insert, update and delete the authenticated user's data through real
SQL, and (from Phase C) create and evolve real PostgreSQL tables, without inventing an
alternative database. Two hard rules survive every phase:

1. **No secrets.** The agent's SQL identity has no access to `provider_credentials`,
   `orchestrator_settings`, `users` or `llm_calls`, enforced by Postgres grants, not prompts.
   Usage is reachable through the aggregate-only `get_usage` tool (see C.1a) instead, never as a
   table grant.
2. **Ordinary data is recoverable.** Damage is audited and recoverable; the security machinery
   is not built to prevent every possible mistake.

**Deliberately out of scope for v1:** modifying application-owned schema (Phase E), and
database-level foreign keys between agent tables and app tables.

---

## The contradiction this doc must resolve

An earlier draft claimed the `create_table` helper "guarantees" user-isolation via RLS on every
agent table. That claim was wrong. A table **owner** may run:

```sql
alter table agent.t disable row level security;
alter table agent.t no force row level security;
drop policy user_scoped on agent.t;
alter policy user_scoped on agent.t using (true);
```

So an agent that both **owns** a table and has **unrestricted DDL** over it can always defeat
RLS on that table. There is a genuine trilemma:

- **P1** the agent has unrestricted DDL over its own tables,
- **P2** every agent table is guaranteed to isolate rows by `user_id`,
- **P3** the agent cannot defeat that isolation.

**P1 ∧ P3 is impossible for tables the agent owns.** Ownership *is* the right to change RLS. No
helper that runs as the agent can fix this, because the helper runs with the agent's own
ownership.

### Resolution chosen for v1 (α): scope the guarantee, don't fake it

**Cross-user isolation is a Postgres-enforced property of application-managed tables only.**
Agent-created tables are explicitly *deployment-scoped workspace data* with no isolation claim.
This is honest, matches the single-user reality already recorded in `docs/spec.md` §89, and costs
no new machinery.

- The agent **cannot** touch the isolation of app tables. They are owned by a role it is not a
  member of, so `alter table recipes_meals ...`, `drop policy`, `grant`, and `alter ... owner to`
  are all denied by Postgres (see the guarantee table below).
- The agent **can** defeat RLS on tables it creates. The `create_table` helper (Phase C) still
  stamps `user_id uuid not null default app_current_user_id()` + `FORCE ROW LEVEL SECURITY` + the
  canonical `user_scoped` policy, so a well-behaved agent's tables filter correctly and a
  cross-user read is the exception rather than the default. But this is a **convention, not a
  boundary**, and this doc will not call it one again.
- Consequence: two users' agents share one `agent` schema and could read each other's
  agent-created tables. Today there is one household user. If that changes, adopt β or γ.

### Upgrade path (β / γ) — if multi-user isolation of agent tables ever matters

- **β — separate ownership from execution.** A trusted role owns agent tables; the agent gets DML
  plus a *mediated* DDL tool that executes on the owner connection and re-asserts RLS after every
  DDL. Agent never owns → P3 holds; DDL is via tool, not raw SQL (P1 weakened by design).
- **γ — external enforcer.** A superuser-created `ddl_command_end` event trigger on the `agent`
  schema that raises (aborting the DDL) if an agent table ends up with RLS disabled or the
  canonical policy missing. Keeps raw DDL; adds one superuser object.

Design v1 so β is a drop-in: agent tables already carry `user_id` + the canonical policy, so only
*ownership* and *who executes DDL* would change.

### What Postgres already blocks on its own

`dibbler_agent` is `NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`, holds no role memberships
and no `WITH GRANT OPTION`. That combination makes the following impossible without any
application logic:

| Attempt | Why it fails |
|---|---|
| `grant ... on recipes_meals to ...` | not the owner, no grant option |
| `grant some_role to ...` / `alter role ...` | no admin option, not superuser |
| `alter table recipes_meals ... owner to x` | not a member of `x` |
| `set role dibbler_app` / another role | not a member |
| `alter table recipes_meals disable row level security` | not the owner |
| `drop policy ... on recipes_meals` | not the owner |
| `create event trigger ...` | superuser only |
| `create extension ...` | no `CREATE` on the database (PG16 default; not granted) |
| `pg_read_file(...)` / `copy ... program` | superuser / `pg_read_server_files` only |
| hand ownership of an agent table to an admin role | not a member of that role |

One thing is not blocked: changing RLS on the agent's **own** tables. α accepts that; β/γ close it.

---

## Phase plan

| Phase | Scope | Gate |
|---|---|---|
| **A** | Separate `dibbler_agent` role, credential isolation, user-scoped second connection. **No schema, no `CREATE`, no DDL.** | Build first, non-destructive |
| **B** | `run_sql` (read + write) + `sql_audit` + read-only unattended + result caps. **Built** (introspection tools deferred) | Done |
| **C** | `agent` schema + `CREATE` there + real DDL + introspection + server-side cursor cap. **Built** (verified live) | Done |
| **D** | Recovery: operation-linked encrypted checkpoint per agent mutation + bounded GC + fail-closed. **Design ready — awaiting review** | Gate for unrestricted destructive use |
| **E** | Core-schema changes via privileged approval | Deferred |

A–C are additive and non-destructive. Destructive autonomy (unrestricted `DELETE`/`DROP`,
unattended `agent_routine` writes) is **not** enabled until D lands.

---

## Review resolutions (five open points)

### 1. Can the agent reach secrets indirectly?

Audited the whole schema. **No indirect path exists today**, and the design keeps it that way.

- The only function in the database is `app_current_user_id()` (`0002_schema.sql:16`) — plain
  `language sql stable`, **not** `SECURITY DEFINER`, reads only `current_setting`. Every other
  migration defines no functions, no triggers, and no views.
- There are **no grants to `PUBLIC`** anywhere; every grant names `dibbler_app` explicitly, and
  the only `alter default privileges` also targets `dibbler_app` (`0002:91-93`). A new role
  therefore inherits nothing automatically.
- `provider_credentials` has **no RLS** (deliberately), so its protection is purely grants. That
  makes the migration rule absolute: **never** `GRANT ... ON ALL TABLES IN SCHEMA public`. Such a
  grant would sweep in `provider_credentials`, `orchestrator_settings`, `users` and `llm_calls`
  and defeat the entire phase. `0042` grants an explicit allow-list only.
- No `CREATE` on the database ⇒ no `CREATE EXTENSION` ⇒ no `dblink`/`postgres_fdw` route to
  another host. No superuser ⇒ no `pg_read_file`/`COPY … PROGRAM` ⇒ no filesystem read of `.env`.
- Non-superusers see other sessions' `pg_stat_activity.query` as `<insufficient privilege>`, so
  the agent cannot watch the app's SQL text.

**One future landmine, flagged now:** in Phase D, `archive_command` becomes visible via
`pg_settings` (readable by any role). It must therefore never embed bucket/age credentials
inline — it should read them from the environment of the postgres container instead.

### 2. Verification covers allowed operations, not just denied ones

Both tiers assert the positive path explicitly: authorized `SELECT`/`INSERT`/`UPDATE`/`DELETE` on
a granted table, that RLS scopes rows *to* the current user (not merely away from others), and
that the agent pool's transaction actually issues the scoping call. See "Block A verification"
below — assertions are labelled ALLOW / DENY.

### 3. `agentDb` must not widen every plugin

**Not added to `PluginDeps`.** It is constructed in `orchestrator/src/index.ts` (the composition
root) and will be consumed there by Block B's core tool only — the same tier `tools/whoamiTool.ts`
already occupies, never `pluginLoader.ts`'s plugin-scoped deps. A plugin that never asks for the
agent identity can never receive it. Block A constructs and probes it; nothing consumes it yet.

### 4. Connection init and transaction scoping with two pools

Each pool is an independent `pg.Pool`; `createPostgresClient` wraps one pool with no shared
state, and `withUserScope` opens `BEGIN` → `set_config('app.current_user_id', $1, true)` →
work → `COMMIT` on that pool's own connection. The `true` makes the setting transaction-local, so
it resets on commit/rollback and cannot leak across pooled reuse. The agent pool is additionally
`max: 3` and tagged `application_name = 'dibbler-agent'` for `pg_stat_activity`. Total
connections = app pool (default) + 3, well inside Postgres's default 100. No cross-talk is
possible: two clients, two pools, two sets of connections.

### 5. Independent deploy and rollback

Block A is **purely additive** — one role, one schema-less grant set, one optional pool. It alters
no existing object, revokes nothing, and changes no existing query path.

- **Deploy code without the migration, or vice versa:** `startAgentDatabase` returns `undefined`
  and logs "disabled" when `DIBBLER_PG_AGENT_USER` / `DIBBLER_AGENT_APP_PASSWORD` are unset, so
  the orchestrator boots exactly as before. If the env vars are set but the role is missing, the
  probe fails **non-fatally** (logged, pool closed) and the app is unaffected.
- **Rollback:** stop setting the env vars (feature off, zero code change), or run the teardown at
  the end of `0042_agent_role.sh`'s header comment
  (`drop owned by dibbler_agent; drop role dibbler_agent;`). Nothing else references the role.

---

## Block A — detailed design

### A.1 New database identity

`db/migrations/0042_agent_role.sh` (shell, like `0001_create_app_role.sh`, to inject the password
from the environment). Runs at initdb on a fresh volume; applied by hand to an existing one.

```sql
create role dibbler_agent
  login password :'agent_password'
  nosuperuser nobypassrls nocreatedb nocreaterole;

grant connect on database dibbler to dibbler_agent;
grant usage on schema public to dibbler_agent;              -- RLS policy + table resolution
grant execute on function app_current_user_id() to dibbler_agent;

alter role dibbler_agent set statement_timeout = '30s';
alter role dibbler_agent set lock_timeout = '5s';
alter role dibbler_agent set idle_in_transaction_session_timeout = '60s';
alter role dibbler_agent set search_path = public;           -- widened to "agent, public" in Phase C
```

**No `create schema agent` and no `CREATE` grant in Block A** — creating a schema owned by
`dibbler_agent` would itself confer `CREATE` on it (schema owners have it implicitly), which is
Phase C's capability and is gated on this boundary passing first.

### A.2 Grants — user data only, explicit allow-list

```sql
grant select, insert, update, delete on
  unstructured_notes, recipes_meals, shopping_logs, meal_plan_entries,
  lists, list_items, notes, folders, chat_sessions, chat_messages,
  documents, document_chunks, calendar_events, active_timers,
  scheduled_jobs, notification_logs, prompt_presets, household_memory
  to dibbler_agent;
```

Deliberately **not** granted: `provider_credentials`, `orchestrator_settings`, `users`,
`llm_calls`, `notion_sync_map`, `calendar_google_sync_map`, `chat_sync_points`, `chat_chunks`,
`chat_memory_entries`. No `REFERENCES`, no `CREATE` — deferred (A.4 / Phase C). The exclusion list
is internal bookkeeping plus the secret/system boundary; widening it is a deliberate edit.

Tables added after 0042 must be appended to this allow-list on purpose — the list above is not
retroactive. Each package's grant migration does that for the tables it adds; until each file is
applied, `list_tables` omits those tables and `run_sql` answers "permission denied". All of them keep
the standard `user_scoped` RLS, so the grant widens *which tables* the agent may touch, never *whose
rows* it sees.

### A.3 Connection path

- `.env` / `docker-compose.yml`: `DIBBLER_PG_AGENT_USER=dibbler_agent` and a new secret
  `DIBBLER_AGENT_APP_PASSWORD`, seeded like `DIBBLER_APP_PASSWORD`. The postgres service also
  gets the password so the initdb script can read it.
- `orchestrator/src/io/agentDatabase.ts` — a small IO Wrapper owning the optional second pool.
  `startAgentDatabase(env, createPool)` returns `undefined` when the env vars are absent or the
  probe fails, otherwise a `PostgresClient` built from a `max: 3`, `application_name:
  'dibbler-agent'` pool. The injectable `createPool` is what `verify-agent-identity.mjs` fakes.
- `orchestrator/src/index.ts` calls `await startAgentDatabase()` in the composition root. Block A
  discards the return (nothing consumes it); Block B captures it and wires the core SQL tool. It
  is **not** placed in `PluginDeps`.

### A.4 Foreign keys deferred (review correction, accepted)

`dibbler_agent` is **not** granted `REFERENCES` in v1. An agent-owned table with an FK to
`recipes_meals` would create a hard dependency from evolving agent schema onto an app-owned table,
complicate core migrations, and — because `RESTRICT` is the default — let an agent table **block
deletion** of a recipe. Joins on stable `recipe_id` UUID columns need no constraint.

---

## Block A verification

Two tiers, per `docs/verification.md`. The policy proof is deployed; the wiring proof is local.

### Deployed — `db/checks/verify_agent_boundary.sql`

Run **as the superuser** (`dibbler_admin`), which inserts fixture rows and then
`SET ROLE dibbler_agent` for the assertions — after `SET ROLE` the session is non-superuser and
`NOBYPASSRLS`, so both ordinary grants and RLS apply exactly as at runtime. (`dibbler_app` is not
a member of `dibbler_agent` and so cannot `SET ROLE` to it; the superuser can.)

```
docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler -f /checks/verify_agent_boundary.sql
```

One transaction, rolled back. Assertions — each `deny` guards against a missing privilege *or* a
too-broad grant:

| # | Kind | Assertion |
|---|---|---|
| 1 | ALLOW | after `set role`, `current_user = dibbler_agent` |
| 2 | DENY | `select` from `provider_credentials` |
| 3 | DENY | `select` from `orchestrator_settings`, `users`, `llm_calls` |
| 4 | ALLOW | `select` from a granted table (`unstructured_notes`) |
| 5 | ALLOW | `insert`/`update`/`delete` own row in a granted table |
| 6 | ALLOW | rows *for the current user* are visible (positive RLS path) |
| 7 | DENY | `select` of another user's rows returns 0 (RLS) |
| 8 | DENY | `insert` claiming another user's `user_id` is rejected (RLS `WITH CHECK`) |
| 9 | DENY | `alter table recipes_meals …` (not owner) |
| 10 | DENY | `alter table recipes_meals disable row level security` / `drop policy` |
| 11 | DENY | no role membership; no `WITH GRANT OPTION` on app tables; `alter role … superuser` rejected |
| 12 | DENY | `create table public.x`, `create extension dblink`, `pg_read_file(...)` |

### Local — `orchestrator/scripts/verify-agent-identity.mjs`

Registered in `orchestrator/package.json`'s `verify` chain. Uses a `pg`-shaped fake factory
(the `verify-loop.mjs` pattern). Asserts:

1. ALLOW/off: env without the agent vars → returns `undefined`, no pool constructed.
2. config: with the vars set, the pool is constructed with `user=dibbler_agent`, the given
   password, `max: 3`, `application_name='dibbler-agent'`.
3. scoping: the returned client's `withUserScope` issues `BEGIN` then
   `set_config('app.current_user_id', $1, true)` **on the agent pool**.
4. isolation: an app client and an agent client keep separate `set_config` histories.
5. resilience: a failing probe closes the pool and returns `undefined` (non-fatal).

Proves *wiring* only; the deployed script proves the policy.

> **Note on the GRANT assertion (caught during the live run).** Postgres does *not* raise on a
> `GRANT` attempted by a non-owner — it emits `WARNING: no privileges were granted` and no-ops. So
> a statement-outcome probe is the wrong test; the script asserts the capability directly
> (`has_table_privilege(…, 'SELECT WITH GRANT OPTION')` = false). Worth remembering for any future
> privilege check: "the statement didn't throw" is not "the privilege was denied".

---

## Corrections carried from review

1. **Recovery priority (accepted).** A/B/C ship before PITR; they are additive and
   non-destructive. D is the gate to unrestricted destructive use, not a prerequisite for first
   SQL operations.
2. **No long-held transactions for approval (accepted).** Approval is **pre-execution**:
   propose → token → execute in a normal short transaction. Withdrawn: holding a transaction open
   across a human interaction.
3. **SQL pattern checks are not a boundary (accepted).** `delete from t where true` passes a
   "has `WHERE`" check; row limits don't bound work. Pattern checks are advisory only. Security
   rests on role permissions (A), timeouts (A), transaction boundaries (B), audit (B), recovery (D).
4. **`REFERENCES` dropped from v1 (accepted).** See A.4.

---

## Block B — implemented (bounded slice)

Built: `orchestrator/src/tools/runSqlTool.ts` (`run_sql`), `orchestrator/src/tools/coreTools.ts`
(registration rule), `DbSession.execute` + `withUserScope(…, { readOnly })` in
`orchestrator/src/io/postgres.ts`, and `db/migrations/0043_sql_audit.sql`. Registered core-side
(`index.ts` via `createCoreTools`), so it never reaches a plugin. No DDL, no privileged path.

### Confirmations

1. **Fail closed when `agentDb` is unavailable.** `createCoreTools` returns `[]` with no `agentDb`,
   so `run_sql` is never registered and the model never sees it. There is no app-pool fallback in
   any path. Asserted by `verify-agent-sql.mjs` case 8.
2. **No credentials to the model.** Input is the SQL text only; output is rows. Errors are the
   driver's message (a permission error, say) — no DSN/user/password is ever part of the tool
   payload or the registration. Independently, the agent role cannot read `provider_credentials`
   (Block A deny set) nor `sql_audit` (new deny assertion).
3. **Disabling is the rollback.** Unset `DIBBLER_AGENT_APP_PASSWORD` → no agent pool → no tool.
   `DROP OWNED`/`DROP ROLE` is never automated.

### Audit — non-atomic by design, and stated as such

Agent SQL and the audit write run on **different connections** (agent pool vs app pool), so this
is *not* atomic and the design does not claim it is. The lifecycle, per `run_sql` call:

- **attempted** — a row is inserted and **committed in its own app-pool transaction BEFORE the
  statement runs**. If that insert fails, the tool **refuses to execute** (fail closed). So any
  statement that runs has a committed attempt row as its floor.
- **succeeded / failed** — written afterwards by a best-effort `UPDATE` (command tag, row count,
  duration, error). If that update fails, the row stays `attempted` and the tool logs at ERROR with
  the audit id. The statement's *result* is still returned to the model.
- Consequence: a **successful mutation can never silently disappear** — worst case the audit row
  reads `attempted` (indeterminate outcome), never absent. The `sql_audit_unfinished` partial index
  makes `attempted` rows easy to find and reconcile.
- The agent role is granted nothing on `sql_audit`, and the table is RLS-scoped, so agent SQL
  cannot read, alter, or delete its own audit trail.

### Single statement — PostgreSQL-owned, not a semicolon split

`run_sql` executes through `DbSession.execute`, which sends the text via the **extended query
protocol** (`queryMode: 'extended'`). Postgres's Parse step rejects more than one command in a
single message (`cannot insert multiple commands into a prepared statement`), so a second statement
cannot ride along past the execution controls — including the read-only gate below. This is
deliberately not a "split on `;`" or keyword check. The same single-statement property means a call
cannot `SET statement_timeout = 0` *and* then run an unbounded query in one go, since the role-level
timeout re-establishes on the next transaction.

### Bounded results

- **Rows:** capped at `MAX_ROWS = 200` before anything is returned.
- **Cells:** each value's length capped at `MAX_CELL_CHARS = 2000` (strings and serialized
  objects), so one wide column can't dominate.
- **Bytes:** the assembled payload is capped at `MAX_OUTPUT_BYTES = 60000` by dropping rows;
  `util/truncateForContext.ts` is the last-resort cut only if a single row still exceeds the cap.
- The role-level `statement_timeout` (30s) is the bound on **work**; the row/byte caps bound only
  the **result**.

### Unattended writes

Under an `agent_routine` task (`getCallContext().kind === 'agent_routine'`), `run_sql` runs inside
`SET TRANSACTION READ ONLY`, so Postgres itself rejects any write — no SQL text can talk around it.
Attended (chat) calls may write.

### Block B limitations (honest)

- **Peak memory for a single oversized value is not strictly bounded.** The row/byte caps limit
  what reaches the model, but the driver still materializes whatever the statement returns before
  JS can trim it; `statement_timeout` is the coarse bound. A `select repeat('x', 400000000)` is
  bounded only by that timeout and `statement_timeout`'s own behavior.
- **The row cap is client-side**, not a server-side `LIMIT` (wrapping arbitrary SQL in a subquery
  is not safe across `SHOW`, `EXPLAIN`, `TABLE`, etc.). Server-side row limits would need a cursor
  and a much narrower accepted statement set.
- **Introspection helpers were not part of this slice.** `list_tables`/`describe_table` were added
  later in Block C (see C.1); `run_sql` still reaches `information_schema` when a question is not
  covered by those two tools.
- **The agent loop still opens an app-pool transaction per tool call** (`loop.ts`'s uniform
  `withUserScope`), which `run_sql` doesn't use. It costs one idle connection for the duration of
  the call; not a correctness issue, but noted.

### Verification

- **Local** `orchestrator/scripts/verify-agent-sql.mjs` (in the `verify` chain): 20 assertions over
  the real `postgres.ts` transaction logic with pg-shaped fakes — extended-protocol call, audit
  order (committed attempt → execute → outcome), fail-closed on attempt failure, unattended
  `SET TRANSACTION READ ONLY`, row/byte caps, and no-tool-without-`agentDb`.
- **Deployed**: `db/checks/verify_agent_boundary.sql` now also asserts the agent cannot read or
  write `sql_audit`; the extension-protocol single-statement rejection is confirmed against the
  live instance (see the run log in the Block B report).

---

## Block C — implemented (schema discovery, agent-schema DDL, cursor bounding)

Built: `db/migrations/0044_agent_schema.sql` (the `agent` schema), `tools/listTablesTool.ts` and
`tools/describeTableTool.ts` (introspection), the cursor path in `tools/runSqlTool.ts`, and the
registration rule in `tools/coreTools.ts`. Every privilege claim below was confirmed live against
the running instance (results in "Privilege complications").

### C.1 Schema discovery

Two read-only core tools (gated on `agentDb`, same fail-closed rule as `run_sql`), querying
`pg_catalog` rather than `information_schema` because defaults, constraint definitions and index
details are only reliable there. Both restrict visibility to schemas `public` and `agent`.

- `list_tables()` → `[{ schema, name, kind, estimatedRows }]`, filtered to objects the agent can
  `SELECT` (the same authorized set `run_sql` can query, so unauthorized system tables are neither
  listed nor implied). `agent` tables appear with their `agent.` schema prefix. Source: `pg_class`
  ⋈ `pg_namespace` for `relkind in ('r','p','v','m')`, `reltuples` for a rough estimate.
  (Deviation from the design's `accessible` flag: filtering to the authorized set is stricter and
  makes the flag redundant.)
- `describe_table(table text)` → columns (`name`, `type`, `nullable`, `default`), constraints
  (PK / unique / check / FK with the referenced table), and indexes. Resolves the argument with
  `to_regclass($1)` (safe, parse-only, no injection) and rejects anything whose namespace is not
  `public`/`agent` or that the agent cannot `SELECT`.

Introspection is metadata-only and does not mutate, so it is **not** audited (Block B's audit is
for executed SQL; DDL is audited because it runs through `run_sql`).

### C.1a Usage, without a grant on `llm_calls`

`get_usage` (`orchestrator/src/tools/getUsageTool.ts`) is the answer to "why can't I ask the agent
what I spent?" — the boundary stays closed and the agent gets a narrow capability instead.

`llm_calls` is RLS-exempt (0035's own note), so a `SELECT` grant would be all-or-nothing: the agent
would read every member's task ids, chat ids, model history and costs through any `run_sql` the
model writes, and there is no `user_id = app_current_user_id()` policy to fall back on. That is why
`0042_agent_role.sh` keeps it closed and `list_tables` filters it out.

The tool runs the same read model as `GET /v1/usage` (`io/usage.ts`'s `buildUsageReport`) inside the
transaction `loop.ts` already opened, so it needs no second connection and no new privilege:

- The caller comes from `ctx.userId`; the argument schema has no `user_id` at all.
- `scope: 'household'` is checked against `users.is_admin` on every call (0097). That flag is the
  household admin role, and is true for everyone while nobody is an admin — so the tool is open by
  default and closed for a non-admin member only once someone is flagged. A member who is not covered
  gets an error rather than a silent downgrade, so the model can't mistake one for the other.
- The result deliberately drops `recent` — the recent-call list carries chat and job titles, which
  an aggregate question has no need for. What leaves the tool is numbers over a range.

Registered beside `generate_image`/`read_image`, not behind `agentDb`, because it reads through the
app client rather than agent SQL. `verify-agent-sql.mjs` asserts it stays registered with no agent
identity, and `verify-usage.mjs` asserts the scope/scoping behaviour against a fake session.

### C.2 Real PostgreSQL DDL in `agent`

No new execution path: DDL flows through the existing `run_sql`. Grant the agent `CREATE` on one
schema and real DDL "just works":

```sql
-- db/migrations/0044_agent_schema.sql (hand-applied, as dibbler_admin)
create schema agent;                              -- owned by dibbler_admin, NOT the agent
grant usage, create on schema agent to dibbler_agent;
alter role dibbler_agent set search_path = public, agent;
```

Design choices, each load-bearing:

- **The schema is owned by `dibbler_admin`, not the agent.** Ownership lets a role
  `DROP SCHEMA … CASCADE`. Keeping the schema admin-owned while granting `CREATE` lets the agent
  create/alter/drop its *tables* (it owns them) but not obliterate the schema itself. Ownership
  stays the boundary: app tables are owned by `dibbler_admin`, so every `ALTER TABLE`/`CREATE
  INDEX`/`DROP` against them is denied (`must be owner of table recipes_meals`, confirmed).
- **`search_path = public, agent` (public first).** Core tables always win unqualified
  resolution, so an agent table can never *silently shadow* a core table. Unqualified `CREATE`
  resolves to the first schema (`public`) and fails with `permission denied for schema public`
  (confirmed — Postgres does not fall through), which pushes the model to write
  `create table agent.receipts (…)`. Agent tables remain readable unqualified via the fall-through.
- **No `create_table` RLS-stamp helper.** Per the α resolution, agent tables are deployment-scoped
  and their RLS is explicitly not tamper-proof; a helper that "guarantees" RLS would repeat the
  claim this doc retracted. Agent tables carry **no** RLS and make no isolation claim.
- **No `REFERENCES` grant** (still deferred): FKs between agent tables work (agent owns both), but
  an FK to a core table is denied (`permission denied for table recipes_meals`, confirmed). Joins
  use stable UUID columns, as before.

### C.3 α isolation (restated, not re-litigated)

Agent tables are deployment-scoped. The agent owns them, so it can `ALTER TABLE … DISABLE ROW LEVEL
SECURITY`, `DROP POLICY`, etc. — no claim is made that their isolation is tamper-proof. Cross-user
isolation remains a real, Postgres-enforced property of **application-managed** tables only, which
the agent cannot own or alter. Single-user today; β/γ remain the upgrade path if that changes.

### C.4 DDL auditing

Free: DDL runs through `run_sql`, so it inherits Block B's exact attempted/outcome lifecycle, the
`sql_audit` row, the fail-closed attempt write, and the read-only gate for unattended
(`agent_routine`) runs — which blocks DDL outright, since `SET TRANSACTION READ ONLY` rejects DDL.
DDL executes inside the same `withUserScope` transaction, so each statement is transactional and
atomic (Postgres DDL is transactional), and is subject to the role-level `statement_timeout` (30s)
and `lock_timeout` (5s) — an `ALTER` that can't take its lock in 5s aborts rather than piling up.

### C.5 Result handling — server-side cursor, not post-fetch truncation

Design uses a **server-side cursor** so the cap is applied before the driver materializes the
result. Empirical findings that shaped it:

- node-postgres's `rows` option does **not** cap — `select generate_series(1,5) … {rows:2}`
  returned all 5 (it batches by resuming the portal). Rejected.
- `DECLARE … CURSOR FOR <sql>` works **through the extended protocol** and still rejects a
  multi-statement `<sql>` (`cannot insert multiple commands…`), so the single-statement guarantee
  is preserved. `FETCH FORWARD 3` returned exactly 3.
- `DECLARE … CURSOR FOR INSERT …` fails at parse (`syntax error at or near "insert"`) **without
  executing the write**, and a `ROLLBACK TO SAVEPOINT` recovers the transaction (confirmed) — so
  it is safe to *try* the cursor and fall back.

Implemented behavior (`run_sql`, inside the existing transaction):

- A statement whose **first keyword is a query** (`SELECT`/`VALUES`/`TABLE`/`WITH`) runs behind a
  cursor: `savepoint` → `declare agent_sql_cur no scroll cursor for <statement>` (extended) →
  `fetch forward 201 from agent_sql_cur` (extended, server-side cap) → `close`. Postgres hands the
  driver at most `MAX_ROWS+1` rows.
- Any other statement (writes, DDL) executes directly through the extended protocol.
- If the DECLARE fails with a **recognized cursor-incompatibility** — SQLSTATE `42601` whose
  `position` points at a data-modifying keyword (a `WITH … INSERT/UPDATE/DELETE/MERGE`) — it rolls
  back to the savepoint and runs the raw statement directly. **Every other error (permission, lock
  timeout, a genuine syntax error, connection failure) propagates — the statement is never
  retried.** The fallback re-runs the raw text through the extended protocol, so a multi-statement
  input cannot slip through it.
- Caps: `MAX_ROWS = 200` (fetch `MAX_ROWS+1`), `MAX_CELL_CHARS`, `MAX_OUTPUT_BYTES`, with
  `truncateForContext` the last resort. **Residual limitation (kept documented):** a
  non-cursorable statement with a large `RETURNING` is still capped post-fetch, since Postgres
  can't cursor a data-modifying statement.

### C.6 Verification

- **Deployed boundary** (`db/checks/verify_agent_boundary.sql`, extend): add ALLOW — agent can
  `create table agent.…`, `create index`, `alter table agent.…`; add DENY — `create index on
  public.recipes_meals`, `create table … references public.recipes_meals`, `drop schema agent`.
- **Deployed end-to-end** (the item-6 demonstration, via `POST /v1/tools/run_sql`): (1)
  `create table agent.receipt_items (…)`; (2) `alter table agent.receipt_items add column
  est_servings int`; (3) insert a few rows; (4) `create table agent.meal_cost` + insert; (5) join
  `agent.meal_cost` to `public.recipes_meals` on `recipe_id` and aggregate (`sum`/`avg`) — the
  grocery-cost acceptance test; (6) attempt `alter table public.recipes_meals …` and confirm
  `must be owner of table`.
- **Local** `orchestrator/scripts/verify-agent-schema.mjs` (in the verify chain): introspection
  tool wiring against a fake agent pool (shapes, schema/authorization filter, `to_regclass` null →
  clean error); cursor path (savepoint → declare → fetch `MAX_ROWS+1` → close) → cap, the
  savepoint fallback for a data-modifying CTE, and that a permission error propagates with no
  retry; and that all three core agent tools register only with an `agentDb`.

### PostgreSQL privilege complications found

1. **Schema owner can drop the schema** → mitigated by owner `dibbler_admin` + `grant usage, create`.
2. **Unqualified `CREATE` does not fall through** the search_path; it fails on the first schema.
   Chosen behavior (public first) forces `agent.`-qualified DDL and prevents shadowing.
3. **Shadowing**: with `agent` before `public` an agent table could silently shadow a core table;
   avoided by public-first ordering.
4. **Cross-schema FKs to core tables are denied** (needs `REFERENCES`, not granted); agent↔agent
   FKs work. Deferred, as agreed.
5. **`CREATE INDEX CONCURRENTLY` cannot run in a transaction block**, so it's unsupported through
   `run_sql`'s transactional path; plain `CREATE INDEX` works.
6. **`VACUUM` cannot run in a transaction block** → unsupported. `ANALYZE` on agent tables is
   allowed (ownership); on core tables it is denied.
7. **Temp tables (`CREATE TEMP TABLE`) succeed regardless of schema `CREATE`** (auto `pg_temp`).
   Session-scoped and harmless, but it is DDL that doesn't touch `agent`; noted, not blocked.
8. **`CREATE TABLE … AS SELECT` / `SELECT INTO`** can materialize data into `agent`, but a source
   like `provider_credentials` is blocked by SELECT privilege — secrets can't be cloned in.
9. **`CREATE` on a schema also permits creating functions/types there**; a `SECURITY DEFINER`
   function created by the agent runs as the agent (owner), so there is no escalation.
10. **Agent tables are invisible to `dibbler_app`** (no grant; `default privileges` only covers
    `dibbler_admin`-created objects) — fine for the agent-only surface, but a future in-app view
    of agent tables would need an explicit grant.
11. **RLS on agent tables is not tamper-proof** (agent owns them) — the α limitation, now with DDL
    it's a "can't do better without β/γ" fact, not a missing feature.
12. **`search_path` is `USERSET`**: the agent can change it per transaction, but only within one
    statement, can't persist it, and gains no privilege; core RLS policies bind their function
    OIDs at creation, so shadowing a function can't defeat core isolation.

## Block D — operation-linked recovery checkpoints (design, revised)

**Scope: this is per-operation recovery for `run_sql` only.** It is not a general "Dibbler undo"
and does not cover plugin writes (`add_list_item`, `create_note`, …) or background jobs — those
still rely solely on the nightly offsite backup. The nightly offsite DR (`backup/`) is unchanged
and remains the only offsite copy. No PITR, no WAL, no incremental engine, no SQL parser.

The recovery unit is the **agent mutation**, not the clock: before every `run_sql` mutation, take a
full encrypted checkpoint of the database and bind it to that mutation's `sql_audit` id.

### D.1 Shape

- One `pg_dump -Fc` of the whole database per agent mutation, piped straight into `age` (no
  plaintext ever hits disk), stored on a host-local `dibbler-recovery` volume, recorded in a
  `recovery_checkpoints` table keyed to `sql_audit_id` **and** to a `checkpoint_id` the orchestrator
  generates.
- Because the checkpoint is taken **before** the mutation, every mutation has a pre-state —
  including a mutation whose audit row is left `attempted` (indeterminate).
- Bounded by a hard budget + GC; when the strategy can't be honoured, **agent mutations fail closed
  and reads continue**.

### D.2 Where it runs — the isolated sidecar, via a DB work queue

`pg_dump` and `age` exist only in the `backup` sidecar; the orchestrator image has neither, and by
design no superuser credentials (a *full* dump needs a role that can read both agent-owned `agent.*`
and `dibbler_app`-invisible `provider_credentials` — i.e. the superuser the sidecar already has).
So the sidecar produces checkpoints, signalled through Postgres (no new listener): `run_sql` inserts
a `recovery_checkpoints` row and polls it; the sidecar's worker claims it, dumps, verifies, marks
`ready`, then GCs.

### D.3 Request state machine

The row's `status` is the whole protocol. `checkpoint_id` is generated by `run_sql` and is the
correlation key end-to-end (row, artifact filename, poll); nothing ever polls "the latest
checkpoint".

**States:** `requested` → `claimed` → `ready` | `failed`; plus `expired`. GC marks a `ready` row's
artifact removed with `deleted_at` (status unchanged).

```
requested --claim(atomic)--> claimed --dump+verify--> ready     (terminal)
requested --abandon/abort--> expired                             (terminal)
requested --reaper(maxAge)--> expired                            (terminal)
claimed   --dump error/verify fail--> failed                     (terminal)
claimed   --reaper(lease)--> requested                           (retryable)
```

**Exact correlation.** `run_sql` generates `checkpoint_id` (uuid) and inserts
`{checkpoint_id, sql_audit_id, user_id, status='requested'}` in one statement; it then polls *that
row only*. The worker's artifact path is deterministic from `checkpoint_id`
(`<checkpoint_id>.dump.age`).

**Atomic claiming.** The worker claims with a single statement, so two workers can never take the
same row:

```sql
update recovery_checkpoints
   set status='claimed', claimed_at=now(), worker_id=$1
 where checkpoint_id = (
   select checkpoint_id from recovery_checkpoints
    where status='requested'
    order by created_at
    for update skip locked
    limit 1)
returning checkpoint_id, sql_audit_id;
```

**Idempotent retries.** The artifact path is a pure function of `checkpoint_id`, so a retry (from a
lease-reclaimed row) rewrites the same path and re-verifies — safe to repeat. A row already
`ready`/`failed`/`expired` is never reprocessed.

**Stale-request recovery.** A `claimed` row carries a lease (`claimed_at`); the reaper resets a
`claimed` row older than the lease back to `requested` (retry), and expires a `requested` row older
than `maxAge`. `run_sql` also expires its own request when it gives up.

**Artifact existence + integrity.** The worker dumps to `<checkpoint_id>.dump.age.tmp`, `fsync`s
the file and its directory, atomically renames to `<checkpoint_id>.dump.age`, then **re-reads the
final file and compares its sha256** before writing `bytes`/`sha256`/`object_key` and flipping to
`ready`. Restore re-verifies the sha256 before decrypting.

**Never proceed on timeout or ambiguity.** `run_sql` proceeds only when the polled row is `ready`
**and** `bytes > 0` **and** `sha256` is present, all within the poll window. On `failed`/`expired`,
timeout, a query error, or a `ready` row missing those fields, it **refuses the mutation**
(best-effort marks its request `expired`) and records the `sql_audit` outcome as `failed`. A
mutation never runs without a durably-ready checkpoint.

**Crash behaviour:**

| Crash point | Result |
|---|---|
| Before the request row commits | No mutation; nothing to clean up |
| After request, before claim | Row stays `requested`; reaper expires it; poll refuses |
| Worker dies mid-claim / mid-dump | Lease expires → row reset to `requested` (retry) or expires; `.tmp` discarded |
| After dump, before rename | Same — `.tmp` is not the artifact |
| After rename, before `ready` | `.tmp` gone, final file exists; retry re-verifies and marks `ready` |
| After `ready`, before the mutation | Mutation runs normally; checkpoint > pre-state (safe) |
| Orchestrator dies after `ready` | Mutation may or may not have run; `sql_audit` row is `attempted`; checkpoint exists → recoverable |

### D.4 Mutation detection — a keyword classifier, not a parser

Reuse `runSqlTool`'s `firstKeyword`: a statement is a **mutation** unless its first keyword is in
the read set `{select, values, table, show, explain}`. Everything else — including `with` — is
checkpointed. `WITH … SELECT` is therefore over-checkpointed; that is the deliberate, parser-free
safe direction, and GC bounds it.

### D.5 Admission limit and health

**Exact metric:** `pg_database_size(current_database())` — the total on-disk size of the current
database including indexes and TOAST. `DIBBLER_RECOVERY_MAX_DB_BYTES` = 256 MiB (268435456) is a
hard limit for the full-dump strategy.

`run_sql` computes a health state before a mutation:

- `db_too_large` — db size > 256 MiB;
- `over_budget` — recovery usage ≥ the hard budget;
- `worker_down` — the worker heartbeat is older than its threshold.

Any non-ok health → **agent mutations are refused with a clear error and remain disabled until the
strategy changes; reads, introspection and every other tool keep working.** The state is surfaced
(D.14).

### D.6 Storage policy and GC

Hard constraints: **budget 2 GiB** (`DIBBLER_RECOVERY_BUDGET_BYTES`) and **cap 100 checkpoints**.
Protected set: **pinned** checkpoints and the **last known-good** checkpoint (newest `ready` and
verified). Targets (best-effort, **not** floors): 20 retained checkpoints and 7 days
(`MIN_COUNT` / `MIN_AGE_DAYS`).

Worker, after each checkpoint and on each loop:

1. `usage` = sum of `bytes` over `ready` rows with `deleted_at is null` (reconciled against the dir).
2. If `usage ≥ GC_HIGH × budget`, delete oldest-first, **skipping the protected set**, until
   `usage ≤ GC_LOW × budget` or only the protected set remains.
3. Enforce the cap: while count > 100, delete the oldest unprotected.
4. Before dumping, project `usage + estimate` (estimate = last ready checkpoint bytes, else the db
   size); if that cannot fit within the budget even after safe GC, mark the row `failed`
   (`over budget after gc`) — **refuse that mutation rather than evict any protected recovery
   point.**

### D.7 Encryption, storage, offsite

- `pg_dump -Fc | age -r $PUBKEY`, temp + fsync + atomic rename; no plaintext at rest; sha256 kept.
- Files live on a host-local `dibbler-recovery` volume, **not offsite**; the nightly `backup/`
  bundle stays the only offsite copy. Host loss loses live checkpoints — what the nightly DR covers.
- Key custody unchanged — the age private key lives in the recovery email and on paper, with a
  working copy on the host (kept in the private recovery runbook) — so a live restore fetches it.
- The dump contains `provider_credentials` ciphertext (already field-encrypted) plus user data;
  `age` is a second layer.

### D.8 Consistency under concurrent writes

`pg_dump` reads one `REPEATABLE READ` snapshot — Postgres provides a consistent whole-DB image
regardless of concurrent writers. Because the checkpoint is taken before the mutation and the
mutation waits for it, it is a genuine pre-mutation image; commits during the dump are preserved by
selective restore. Lock interaction: the dump holds `ACCESS SHARE` per table, so a concurrent agent
DDL can block on it, bounded by the role's 5 s `lock_timeout`. Mutations serialise on the worker.

### D.9 Cost of `pg_dump` per mutation

Every agent mutation pays one full dump: O(db size) read + compress + age + fsync. A few hundred ms
at 12 MB; seconds near 256 MB — which is why 256 MB is the ceiling. Reads pay nothing. Storage grows
one checkpoint per mutation, bounded by GC. No incremental engine.

### D.10 Correlation with `sql_audit`

`recovery_checkpoints`: `checkpoint_id` (pk), `sql_audit_id` (FK), `user_id`, `status` (`requested`,
`claimed`, `ready`, `failed`, `expired`), `object_key`, `bytes`, `sha256`, `db_size_bytes`,
`pg_version`, `worker_id`, `error`, `pinned`, `created_at`, `claimed_at`, `ready_at`, `verified_at`,
`deleted_at`. System-scoped, granted to `dibbler_app` only — never the agent. Given a damaging
`sql_audit` row, its checkpoint is the state immediately before that mutation; `attempted` rows have
a checkpoint too.

### D.11 Restore safety — operator-reviewed helper (implemented)

Selective restoration is a reviewed procedure, not an automatic apply. Two host-side scripts
(`recovery-propose.mjs`, `recovery-apply.mjs`, kept with the deployment's private runbooks) implement it; the
classification they share is the pure `orchestrator/src/util/recoveryDiff.ts`, unit-tested in the
local chain, while the docker/psql/age orchestration is exercised by
the deployment's recovery-restore check against the live stack. The helper runs on the deploy
host, not in a container — it needs docker (for the scratch instance), host `age`, `psql`, and the
backup age key, none of which the orchestrator has.

**Operator steps.**

1. **Propose** (read-only): `node recovery-propose.mjs --checkpoint <uuid> --out plan.json`.
   It verifies the checkpoint row is `ready` and its artifact sha256 matches, associates it with
   the exact `sql_audit_id` it protects, decrypts the artifact with the backup age key, restores it
   into an isolated `docker run --rm` scratch Postgres (never over live), resolves the candidate
   table, and writes a plan whose every row has `decision: null`. Live is touched with `SELECT`
   only.
2. **Review** `plan.json`. Each row shows its key, `status`, the `checkpoint` value, the `live`
   value, the `changedColumns`, and `conflict: true`. Set `decision` per row: `restore` (set the
   row to the checkpoint value, or reinsert it if `missing_in_live`), `delete` (only for a
   `created_after_checkpoint` row you want to remove), or `keep`.
3. **Apply** (separate, explicit): `node recovery-apply.mjs --plan plan.json`. It
   re-reads live, **refuses if any decided row's value has changed since the proposal**, writes a
   `plan.json.pre-apply.json` snapshot of the rows it is about to touch, and applies only the
   approved rows in one transaction on the admin connection. It writes `plan.json.applied.json`.

**Supported cases.** A mutation whose statement is a simple single-target `INSERT` / `UPDATE` /
`DELETE` (the candidate table is extracted without a SQL parser), on a table that has a **primary
key**. Rows are then compared by key, and `changed` / `missing_in_live` / `created_after_checkpoint`
are reported with both values.

**Unsupported / uncertain cases (reported, not guessed).** A statement that is not a simple
single-target DML (CTEs, joins, `INSERT … SELECT`, multi-table), a DDL statement, a table without a
primary key, or a table outside `public`/`agent`: no row-level proposal is offered and the
limitation is listed. Even in the supported case the diff is **every row that differs since the
checkpoint**, not "the rows the mutation touched" — attribution is uncertain, which is why every
difference is a flagged conflict. The proposal also states that a checkpoint is a consistent
snapshot at dump start, not necessarily the exact state immediately before the mutation, since
other transactions may have committed during the dump.

**Failure behaviour (all refuse; none writes).** Missing checkpoint row; checkpoint not `ready`;
artifact sha256 mismatch; a caller-supplied audit id that is not the checkpoint's; decryption
failure (wrong key/corrupt artifact); scratch restore failure; a decided row whose live value
drifted since the proposal; a referenced column no longer present (schema change); a missing key.
`recovery-apply.mjs` never accepts a checkpoint id alone — it requires a reviewed plan file.

**Operator runbook.**

1. **Locate the key.** Checkpoint artifacts are encrypted to the backup age public key
   (`DIBBLER_BACKUP_AGE_PUBLIC_KEY`); the matching private key is the **backup** age key —
   `dibbler-backup-age-key.txt`. A deploy host may keep a convenience copy under its workspace;
   the disaster copies are in
   the recovery email and on paper (the private recovery runbook). The field-encryption key does **not**
   decrypt checkpoints. Pass it with `--age-key` or `DIBBLER_BACKUP_AGE_KEY_FILE`.
2. **Find the mutation and its checkpoint.** `select sql_audit_id, created_at, command, statement
   from sql_audit order by created_at desc limit …;` then `select checkpoint_id, status, object_key
   from recovery_checkpoints where sql_audit_id = '<audit>';` — the checkpoint must be `ready`.
3. **Generate the proposal** (read-only):
   `node recovery-propose.mjs --checkpoint <uuid> --out plan.json`.
4. **Review `plan.json`.** For each row compare `checkpoint` vs `live`, read `changedColumns`, and
   treat every `conflict: true` as needing judgement; set `decision` (`restore` / `keep` /
   `delete`) per row.
5. **Apply:** `node recovery-apply.mjs --plan plan.json`. It re-derives the
   authoritative checkpoint values from the artifact, revalidates live (refusing on drift), writes
   `plan.json.pre-apply.json`, and applies only the approved rows in one transaction.
6. **Verify the outcome:** `node recovery-apply.mjs --plan plan.json --verify`
   reports each decided row as `applied` / `not_applied` / `drifted`.
7. **Crash / retry.** The apply is a single transaction, so a dropped connection rolls it back. If
   you cannot tell whether it committed, run `--verify` and only re-run the apply if the rows
   report `not_applied` — **never replay blindly**.

The nightly off-site backup remains the independent fallback for anything this per-operation helper
does not cover.

No automatic blind upsert, ever. Recovery remains limited to mutations routed through `run_sql`;
plugin writes and background jobs are not covered. The nightly off-site DR backup is unchanged.

### D.12 Retention guarantees vs the hard budget — explicit conflicts

Budget and cap **dominate**; the 20-checkpoint / 7-day numbers are targets, not floors:

1. If checkpoints are large enough that even a few approach 2 GiB, GC keeps only the protected set;
   the target counts are not honoured and that is the intended behaviour.
2. If a new checkpoint can't fit after safe GC, the mutation is **refused**; protected points are
   **never** evicted to make room.
3. If pinned + last-known-good alone approach the budget, GC can't free enough → `over_budget` →
   fail closed + alert. Pins are capped to bound this.
4. The 100 cap is enforced by deleting the oldest unprotected; if all 100 are protected, the cap
   can't be honoured without eviction and the mutation is refused instead.

### D.13 Monitoring

`recovery_checkpoints` is the source of truth: newest `ready` age, `usage`, count, `requested`
stuck past timeout, `failed` runs, worker heartbeat, and the over-budget / db-too-large flags.
Surfaced in the frontend beside the existing backup warning. A push channel (ntfy) was one option
and is unconfigured on this deployment. Alert on worker
not producing `ready` rows, sustained `usage ≥ GC_HIGH`, and any fail-closed event.

### D.14 Live verification

- **Orchestrator (local, fakes):** read → no checkpoint; mutation success; `failed`; timeout;
  ambiguous `ready` (missing sha256) → never executes; `db_too_large`; `over_budget`; `worker_down`.
- **Worker (deployed, real DB + volume):** claim → `ready` with matching sha256 on disk; re-run is
  idempotent; a stale `claimed` row is reclaimed/expired; GC deletes oldest unprotected and keeps
  pinned + last-known-good; over-budget-with-only-protected is refused.
- **End-to-end:** create a test table, mutate (produces a checkpoint), make an unrelated legitimate
  change, restore the checkpoint's victim row after review, assert the victim is restored and the
  unrelated change survived; assert fail-closed with a shrunk budget. Cleans up.

### D.15 Rejected alternatives

Whole-DB point-in-time restore into live (discards unrelated changes); time-based WAL/PITR (larger
surface, worse target here); custom incremental/diff or change capture (out of scope); inline dump
from the orchestrator (new binaries + superuser there); an HTTP listener on the sidecar (no benefit
over the DB queue).

## Block E — sketch (not authorized yet)

Core schema approval: `dibbler_owner` owns app tables; an approval tool executes DDL on a
privileged connection the agent cannot reach. Deferred: the grocery-cost acceptance test is
already satisfied by agent tables joined to `recipes_meals` on `recipe_id`.

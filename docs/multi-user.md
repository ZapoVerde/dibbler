# Who this is for: households, classrooms, teams

Dibbler is **multi-user**, not multi-tenant-by-default. That distinction is the whole of this
document, and it is worth reading before you decide whether it fits your situation.

## The unit is a member, not a family

There is no `households` table. There is no `organisations`, `teams`, `groups` or `workspaces`
table either — and this is deliberate, not an omission.

The tenancy unit is **one row in `users`**. Every content table carries a `user_id`, and every one
of those tables is `FORCE ROW LEVEL SECURITY` with a policy that resolves
`user_id = app_current_user_id()`. The id is set per transaction by `withUserScope`, and the
application role is `NOSUPERUSER NOBYPASSRLS`, so the boundary is enforced by Postgres rather than
by remembering to write the right `WHERE` clause.

What that buys you: **by default, no member can see another member's data — not through the app, not
through a bug in a tool handler, not through a plugin that forgot a filter.** It is the database that
refuses, and the database does not have an off-by-one.

What it costs you: **there is no built-in notion of "this group of people shares this thing."**
Sharing is explicit and per-object, and today it exists on three tables:

| Table | Mechanism |
|---|---|
| `lists` | `shared_with uuid[]` — explicit per-person grants, enforced in RLS |
| `calendar_events` | `visibility 'private' \| 'shared'` |
| `whatsapp_messages` | `shared_with uuid[]` |

Everything else is private to its member. That is a strong guarantee and a real constraint, and you
should choose your deployment shape knowing which one of those you need.

## Three shapes that work today

### 1. A household

Several people, one server, everyone owns their own notes, lists, recipes and calendar. The shared
shopping list is a `lists` row with `shared_with` populated. The agent can reach everything its own
member can reach, and nothing else.

This is the shape Dibbler was built in, and it works.

### 2. A work team — partly

Per-person private workspaces, shared lists and a shared calendar. The agent is useful the same way
it is at home: "what is on the calendar this week", "add milk", "what did we spend on tools".

What works: everything a single member can do, plus the three sharing surfaces above.

What does not: there is no team-level settings scope, no way to say "these five people are a
squad", and `is_admin` is a deployment-wide flag rather than a per-group role. If your team needs
per-group permissions, Dibbler is not that today.

### 3. A classroom — the interesting one

A teacher deployment with a `users` row per student gives **every student a private workspace**,
enforced in the database. That part is genuinely strong: a student cannot read another student's
work even if they know the URL, because the policy refuses regardless of what the application code
asks for.

What a teacher can do today:

- Create the accounts (`Settings → Users`).
- Install or remove plugins deployment-wide (`Settings → Plugins`), so everyone gets the same
  project plugin.
- Set deployment-wide defaults (`Settings → Workspace`).

**What a teacher cannot do today, and should know before planning around it:** read student work.
`FORCE ROW LEVEL SECURITY` on the content tables means an admin is not an exception — `is_admin`
gates administrative routes, not row visibility. There is no `shared_with` on notes, documents or
recipes. So "teacher reviews what each student built" needs one of:

1. Ask the student to share the specific object (works for `lists` and `calendar_events` today).
2. A plugin that owns its own tables and its own sharing rules — a project plugin can declare its
   own schema and its own policies, and that is the intended extension point.
3. A future admin-override mechanism, which does not exist.

Option 2 is the honest answer today, and it is also the reason the plugin authoring path matters
more than the plugin count.

## Why there is no tenancy layer

Adding one would mean choosing a hierarchy — deployment → group → member — and threading it through
90 RLS policies, every tool, and every plugin's stored data. That is a large change, and it would
weaken the guarantee above, because the simplest way to implement "a teacher can see their students"
is to loosen the policy that currently makes leakage impossible.

The current design says: **isolation is the default and sharing is a deliberate act.** If your shape
needs the opposite — everything visible to a group unless marked private — Dibbler is the wrong
tool, and you will find that out in an afternoon rather than in a term.

## What is worth saying to a prospective user

If someone asks whether Dibbler fits a classroom or a team, the accurate answer is:

> Every member gets a private workspace the database enforces. Sharing is per-object and explicit;
> today that is lists, calendar events and WhatsApp messages. There is no group or role hierarchy,
> and an admin cannot read member content. If that is the shape you want, it is a good fit. If you
> need group-level visibility, you would write a plugin that owns that data — which is supported,
> and is how the School package works.

## Related

- `docs/plugin-isolation.md` — what a package can reach, and the measured limits
- `docs/modularity.md` §6 — the ownership rules a package's tables follow
- `docs/external-plugins.md` — a package in its own repo
- `SECURITY.md` — the isolation claims in full, including what they do not cover

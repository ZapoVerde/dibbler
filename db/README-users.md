# Adding a household member

There is no signup flow. Since `db/migrations/0097_user_admin_email.sql`, the normal way to add
someone is **Settings → Users** in the Dibbler frontend, signed in as an admin: give a name and the
Google address they sign in with, and Dibbler resolves that verified Cloudflare Access identity to
their own `user_id`.

Two facts worth carrying into any debugging session:

- **An email is a mapping, not an invite.** Dibbler decides *which member* an Access identity is;
  Cloudflare decides *whether* that identity may reach the origin at all. Adding an address to the
  Users tab does nothing until Cloudflare's Access application also admits it. The Users tab's
  **Sync to Cloudflare** pushes the list; a policy whose include rule is a domain or a Google group
  cannot be pushed and the tab says so.
- **Removing a member is revocation, never deletion.** The email is cleared, so they can no longer
  authenticate. Their notes, chats, calendar and everything else are untouched — 43 of the foreign
  keys pointing at `users` do not cascade, so deleting a real member's row would fail against their
  own data anyway. There is deliberately no "delete member and all their data" action.

## Admin

`users.is_admin` is the admin role: it grants the `/v1/admin/*` surface (behind a Cloudflare Access
identity) and the household-wide Usage report. While nobody is flagged, **every member is an
admin** — the open-until-configured bootstrap rule, so a fresh install needs no data step.

The static `DIBBLER_ADMIN_API_KEY` is a second door and is always admin, which is what makes
flagging the first admin safe: you can always get back into Settings to unflag yourself.

Urge/Quotes visibility is a **separate** flag (`users.private_sections`). Granting somebody admin
does not hand them another person's private sections, and the person who can see those need not
administer anything.

## The manual paths (bootstrap and break-glass)

Still supported, and the only options when the frontend is unreachable.

### 1. Insert the `users` row

Only the Postgres superuser can do this — the `dibbler` door runs as `dibbler_agent`, which holds no
grant on `users` (`db/migrations/0042_agent_role.sh`).

```sql
insert into users (name, email) values ('Alex', 'alex@example.com') returning user_id;
```

`email` is optional: a member with no email simply cannot sign in through Cloudflare Access and
must use an API key. Note the returned `user_id` — the key path below needs it.

### 2a. Manual API key (works everywhere)

Add a `key:user_id` pair to `DIBBLER_API_KEYS` in `.env` (comma-separated if more than one already
exists), generate the key with `openssl rand -base64 32`, redeploy. This remains the only option for
anything that isn't a browser behind Cloudflare Access — Open WebUI's chat/tool traffic, `dibbler`,
scripts. It is checked *before* the email lookup, so it is also the path that still works if the
members table is unavailable.

The new member pastes this key into the frontend's unlock screen once; it's then kept in that
browser's `localStorage`.

### 2b. `DIBBLER_ACCESS_EMAILS` (bootstrap/break-glass)

If `DIBBLER_ACCESS_TEAM_DOMAIN`/`DIBBLER_ACCESS_AUD` are configured, an `email:user_id` pair in
`DIBBLER_ACCESS_EMAILS` also resolves — same comma-separated shape as `DIBBLER_API_KEYS`. It is
consulted before `users.email`, needs no database round trip, and is the only mapping that still
works if the members table is unreachable. Prefer the Users tab for anything routine.

The household member must also be allowed by the Cloudflare Access application itself (Zero Trust
dashboard, or the Users tab's sync).

## Secrets the Users tab's sync needs

- `cloudflare_access_api_token` — a Cloudflare API token scoped to **Access: Apps and Policies
  Edit**. Set it in Settings → Household → provider credentials; it is encrypted, write-only, and
  never shown again (`docs/principles.md` §12).
- `cloudflare_account_id`, `cloudflare_access_app_id`, `cloudflare_access_policy_id` — plain
  selectors, edited on the Users tab, read live on every sync so no restart is needed (§13).

# Security Policy

Dibbler is a self-hosted, single-household platform. It is not a multi-tenant service, and this
document describes what that means for anyone running it or reporting a problem in it.

**Read the second section before you rely on the first.** The guarantees below are real and tested;
they are also narrower than "plugins are sandboxed", and the difference is the whole point of this
page.

---

## Reporting a vulnerability

Open a **private security advisory** on the repository (Security → Advisories → Report a
vulnerability). That keeps the report private until a fix ships.

Please include the version or commit you tested, what you did, and what happened. A proof of concept
against a deployment you own is ideal; do not test against somebody else's instance.

There is no bug bounty and no guaranteed response time. This is a household project with one
maintainer. Expect an acknowledgement in days rather than hours, and a fix for anything that can
lose or expose data as soon as it can be written and verified.

If you have found a way to reach another member's data through the API, or to make the app execute
something it was not asked to, that is the class of report worth sending immediately.

---

## What this deployment guarantees

These are enforced structurally and asserted in `npm run verify` and the deployment's release checks.

- **Secrets are encrypted at rest and write-only.** API keys, tokens and session cookies are sealed
  with AES-256-GCM under `DIBBLER_FIELD_ENCRYPTION_KEY`. No admin surface returns a secret value —
  only whether it is configured and when it last changed. The sealed format carries the writing
  package's id as AES-GCM additional authenticated data, so a package asking *through its own
  `secrets` capability* cannot open a sibling's value: the auth tag fails. (That is a boundary
  against a package using the API normally, not against one going around it — see below.)
- **A purge cannot destroy a value something else still needs.** Credentials are registered with the
  packages that consume them (`key_consumers`). Purging a package removes a credential only when no
  other installed package declares a use for it; otherwise the value survives and the purge report
  names the survivor. Core's own uses are registered the same way.
- **Through the client it is handed, a package cannot grant itself admin or rewrite the users
  table.** Every package's `deps.db` connects as `dibbler_app`, which has no
  `UPDATE`/`INSERT`/`DELETE` on `users` and cannot execute the definer function that changes a role.
  Role changes go through a second Postgres identity (`dibbler_member_ops`) that no package's
  `deps.db` is. the deployment's table-metadata check asserts the refusal, including on the
  definer function — which is what distinguishes a boundary from a rename. **The qualifier at the
  start of this bullet is the honest part:** it holds against the client a package is given, and not
  against a package that reads the ops password out of `process.env` and opens its own connection.
  See the next section.
- **A package cannot change the schema.** `dibbler_app` has no `CREATE` on `schema public`.
  Migrations run as the superuser, from the deploy, not from the application.
- **A disabled package answers nothing.** Turning a package off skips loading its module, its tools,
  its routes, its background jobs and its event-spine sources. Its data is kept and its migrations
  still apply, so re-enabling is not a restore.
- **A broken package degrades, it does not stop the app.** A package that fails to import, declares
  an unsupported API version, or throws while registering is skipped and reported — with a visible
  banner in the Extensions tab, not only a log line. Only missing core environment aborts a boot.
- **No secret material is in git.** The deployed field key, admin key and database password were
  compared byte-for-byte against 300 revisions and do not appear in any of them. `.env` and
  `secrets.enc.env` are not tracked in this repository; only `.env.example`, with placeholders, is.
  The ciphertext lives in its own private repo, checked out as a sibling of this one, and
  `scripts/deploy.sh` copies it into the deploy tree — so a clone of this repository has everything
  needed to run the code and nothing needed to decrypt anyone's data. This was checked rather than
  assumed, because it is the one mistake a public repo cannot take back — but it is a check over the
  history that existed when it was run. **The ciphertext is in this repo's history**, added in
  `82ff26c` and removed from the tree on 2026-12-06; it is still retrievable from any commit before
  that, so treat a public release of this repository as publishing it. Re-run the check before ever
  publishing a fork with your own deployment's values in the tree.
- **Per-member isolation is enforced in the database, not in `WHERE` clauses written by hand.** The
  user-scoped tables are RLS-forced, and a scoped query runs inside a transaction with the member's
  id set by the client wrapper.

## What it does **not** guarantee

**Plugins run in the same process as core, with the same access.** That is a deliberate design
choice — it is what makes a plugin pleasant to write, and it is the same choice SillyTavern makes —
and it means a plugin you install is not sandboxed from Dibbler itself.

Concretely, a package that deliberately goes looking can read `process.env`, and that environment
holds the field-encryption key, both database passwords and the admin API key. From inside a tool
handler it can therefore decrypt stored secrets, connect to Postgres as the application role,
connect as the member-ops role, or present the admin key to the admin API. This was measured, not
assumed; the five findings and a working reproduction are in
[`docs/plugin-isolation.md`](docs/plugin-isolation.md).

So the honest statement of the property is:

> **Installing a plugin is trusting its author with everything Dibbler can reach.** A plugin cannot
> *accidentally* reach another package's secrets, damage the membership table, or outlive its own
> data — but a hostile one is not contained.

This is why:

- the plugin list is small and every package is code from this repository;
- installing is placing a directory and rebuilding — there is no install-from-URL path;
- the plan for a real boundary (a plugin-host child process with a curated environment) is written
  down with its costs, and should be done **before** third-party packages exist.

Do not install a package you have not read.

### Also out of scope

- **A compromised host.** Anyone with root, the Docker socket, or the age key can read everything.
  Encryption at rest protects a stolen disk or database dump, not a live intrusion.
- **Denial of service.** A plugin can exhaust memory or connections. There is no resource isolation.
- **A malicious workspace member.** Members are trusted with their own data; the boundary between
  members is enforced by the database, but a member who is also an admin can do anything an admin can.
- **Third-party services.** Data you send to an LLM provider, a school portal, or a calendar feed is
  governed by that provider's policy. Dibbler cannot revoke what it has already sent.

---

## Running it safely

The defaults are chosen to fail visibly rather than silently, but a few things are operator work:

1. **Generate your own keys.** `DIBBLER_FIELD_ENCRYPTION_KEY`, `DIBBLER_ADMIN_API_KEY`, and the
   database passwords must not be the placeholders in `.env.example`. The field key is what makes
   every other secret unreadable without it.
2. **Keep the field key and the age key off the host.** The field key lives in the environment of the
   orchestrator container; the age key that decrypts `secrets.enc.env` and every backup should not be
   on the same machine as the backups. Losing the age key means losing the ability to read every
   backup ever produced, not just future ones.
3. **Put the app behind an authenticating proxy.** The intended shape is Cloudflare Access (or any
   equivalent) in front of the public hostname. The fallback `DIBBLER_API_KEYS` is a static
   `key:user_id` map in the environment — a bearer token with no rotation and no expiry, which is why
   it is the break-glass path rather than the front door.
4. **Do not publish port 8787.** The compose file exposes it on loopback for the `ssh -L` fallback.
   The public route should be the proxy, not the container port.
5. **Rotate a leaked secret by replacing it, then redeploy.** Secrets are write-only by design, so a
   value cannot be read back to check it. Rotating the field key requires re-sealing the stored
   ciphertext; there is no in-place rotation tool today, so treat that key as permanent for the life
   of the data.
6. **Turn off what you do not use.** A disabled package loads no code. Every package that reaches a
   live outside service (a school portal, a mail portal, a portal's sync loops) is off by default;
   leave it off unless the household uses it.

---

## What the Extensions tab shows, and why it matters here

Every installed package appears with its status: ready, needs attention, off, or failed — derived
from what the package declared it needs, not from a guess. A shared secret is reported as
`set` / `not set` with a pointer to the one central credentials list; the value is never rendered.

That surface exists partly for security UX: "the Email tab is gone and I do not know why" is the
failure mode that makes people paste credentials into the wrong place. If a package is failing to
load, the Extensions tab says so with the loader's own reason.

---

## Supported versions

There are no releases yet. Security fixes land on `main`; a deployment is expected to track it via
`scripts/deploy.sh`, which applies migrations before recreating the container so a failed migration
leaves the running stack untouched.

---

*Related reading: [`docs/plugin-isolation.md`](docs/plugin-isolation.md) (measured findings and the
plan for a real boundary), [`docs/extensions.md`](docs/extensions.md) (the secrets seam and the one
credentials list), [`docs/modularity.md`](docs/modularity.md) §12 (known deviations),
[`docs/principles.md`](docs/principles.md) §12 (a secret is write-only).*

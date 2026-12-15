# Dibbler — Installing From Scratch

*The cold-start path: an empty host with Docker, nothing else. For an existing deployment, the
deployment's private runbook covers the workspace/stacks split, deploys and migrations on a live
volume. For restoring a backup rather than starting new, see `backup/README.md`.*

---

## What "from scratch" means here

A brand-new install is four things: an empty Postgres volume, a deploy tree with an encrypted env
file, the containers, and one human account. Only the first three are automated. The fourth is
seeded by `db/migrations/0098_seed_first_admin.sh` on the first boot, but it needs a name and (if you
want Cloudflare sign-in) an email, so it is configured rather than assumed.

Two facts to carry the whole way through:

- **Migrations only run on an empty volume.** `db/initdb` is mounted at
  `/docker-entrypoint-initdb.d`, which Docker's Postgres image runs exactly once, in filename
  order, and never again — five env-dependent shell steps plus `0003_install.sql`, the one
  generated file that consolidates every schema migration (`scripts/release/build-baseline.sh`
  writes it). On an existing volume that directory is invisible; new migrations are applied with
  `db/migrate.sh apply`, which records what it has run.
- **The orchestrator refuses to boot with no LLM connection.** `index.ts` throws
  `no LLM connections are configured` when `llm_connections` is empty, so a cold start *must* set
  `DIBBLER_LLM_PROFILES` once. That one value seeds the registry; afterwards connections are managed
  in Settings → Connections and the env var is inert (`docs/principles.md` §13).

---

## 1. Host prerequisites

```bash
docker network create traefik-net
```

`docker-compose.yml` declares `traefik-net` as `external: true`, so Compose expects it to already
exist and fails with *"network traefik-net declared as external, but could not be found"* if it
doesn't. This is only needed for the public hostname route; nothing else in the stack uses it.

`sops` and `age` are needed to build `secrets.enc.env`, and they are not on `PATH` by default in a
fresh shell. If your host already has them, skip this:

```bash
export PATH="/path/to/sops-and-age:$PATH"   # wherever you installed sops/age
sops --version && age --version
```

(If your package manager has neither, fetch the static `sops` and `age` releases from their
project pages.)

## 2. Create the deploy tree

Dibbler deploys from a *copy* of the repo, not from the repo itself — the repo is the source of
truth, `stacks/dibbler` is what Compose actually builds from, and `.env` lives only in the copy
so an unlucky `git clean` cannot remove a running deployment's secrets).

```bash
git clone <repo-url> Dibbler
cd Dibbler
mkdir -p ../stacks/dibbler    # the deploy tree is a SIBLING of the repo, not inside it
```

Do **not** deploy yet. The ciphertext is not in this repo, so `deploy.sh` has nothing to stage and
will stop before touching anything. Step 3 creates it.

`deploy.sh` refuses to continue if `db/schema.sql` no longer describes the live database
(`scripts/schema-snapshot.sh --check`). On a first install there is nothing to compare yet, so this
cannot fire; from the second deploy on, a migration that changes the schema must come with a
regenerated snapshot in the same commit. Rolling back to an older commit is the one legitimate case
where the snapshot and the database disagree — set `DIBBLER_DEPLOY_SKIP_SCHEMA_CHECK=1` for that.

## 3. Build the encrypted env file

Every secret lives in one `sops`-encrypted dotenv file, never in plaintext on disk. Start from the
committed template, which documents each value inline:

```bash
cp .env.example /tmp/dibbler-first.env
$EDITOR /tmp/dibbler-first.env
```

Generate the values that have no sensible default:

```bash
openssl rand -base64 32   # DIBBLER_PG_SUPERUSER_PASSWORD
openssl rand -base64 32   # DIBBLER_APP_PASSWORD
openssl rand -base64 32   # DIBBLER_FIELD_ENCRYPTION_KEY
openssl rand -base64 32   # DIBBLER_ADMIN_API_KEY
openssl rand -base64 32   # the bearer key for your first user, below
openssl rand -base64 32   # DIBBLER_AGENT_APP_PASSWORD, if you want the SQL agent
```

**Required** — Compose refuses to start without these (`${VAR:?set in .env}`):

`DIBBLER_PG_SUPERUSER_PASSWORD`, `DIBBLER_APP_PASSWORD`, `DIBBLER_API_KEYS`,
`DIBBLER_ADMIN_API_KEY`, `DIBBLER_FIELD_ENCRYPTION_KEY`.

Also worth setting on a cold start:

- `DIBBLER_PUBLIC_HOST` — the hostname Traefik routes to this stack, bare (no `https://`). It must
  match the DNS record and the Cloudflare Tunnel's ingress rule exactly. Without it the router falls
  back to the placeholder `dibbler.example.com` and the real hostname answers **404**. Set
  `DIBBLER_ORCHESTRATOR_BASE_URL` to the matching `https://` URL; OAuth callbacks use it.
- `DIBBLER_LLM_PROFILES` (+ `DIBBLER_LLM_ACTIVE_PROFILE`) — the one-time connection seed. See the
  comment above it in `.env.example` for the exact JSON shape.
- `DIBBLER_EMBEDDINGS_API_KEY` — optional, and only the one-time seed for the first embedding
  space. A Voyage key turns on semantic document search and chat recall; without it the app boots,
  documents save and read, and lexical search answers. Add or switch providers later in
  Settings → Connections → Embeddings; an OpenAI key goes in Settings → Credentials as
  `openai_api_key`. See `docs/modularity.md` §1.
- `DIBBLER_FIRST_ADMIN_NAME` — the first member's display name. Defaults to `Admin`.
- `DIBBLER_FIRST_ADMIN_EMAIL` — optional. Set it to the Google address that will sign in through
  Cloudflare Access. Without it, the first user can only authenticate with a bearer key.
- `DIBBLER_FIRST_ADMIN_USER_ID` — optional. Defaults to
  `00000000-0000-0000-0000-000000000001`, which is what lets you write `DIBBLER_API_KEYS` now and
  have it work on first boot. See step 5.

`DIBBLER_API_KEYS` takes `key:user_id` pairs:

```
DIBBLER_API_KEYS=<the key you generated>:00000000-0000-0000-0000-000000000001
```

Then encrypt it. The ciphertext is kept out of this repo deliberately, in its own directory that
`deploy.sh` copies into the deploy tree on every deploy:

```bash
age-keygen -o ~/dibbler-age-key.txt          # KEEP THIS OFF THE HOST — see step 7
age-keygen -y ~/dibbler-age-key.txt          # prints the public key
export PATH="$HOME/.local/bin:$PATH"   # or wherever you unpacked them
mkdir -p ../dibbler-secrets                  # sibling of the repo, like ../stacks
sops --encrypt --age <age-public-key> \
  --input-type dotenv --output-type dotenv /tmp/dibbler-first.env \
  > ../dibbler-secrets/secrets.enc.env
chmod 600 ../dibbler-secrets/secrets.enc.env
shred -u /tmp/dibbler-first.env
```

**Make it a private git repo, and push it somewhere off this host.** That is the whole reason the
file is not in this one: it is the only copy of every value the stack runs on, and a second machine
is what stops a dead disk from taking the backup set with it.

```bash
git -C ../dibbler-secrets init
git -C ../dibbler-secrets add -A
git -C ../dibbler-secrets commit -m "Initial deployment secrets"
git -C ../dibbler-secrets remote add origin <private-repo-url>
git -C ../dibbler-secrets push -u origin HEAD
```

`scripts/secrets.sh` and `scripts/deploy.sh` find it at `../dibbler-secrets`; set
`DIBBLER_SECRETS_DIR` if you put it elsewhere. The age private key never goes in that repo — it
stays at `~/dibbler-age-key.txt` and off the host entirely (step 7).

## 4. Start Postgres first — this is what runs the schema

`scripts/secrets.sh` resolves the deploy tree from its own location, so it runs from the repo root.

The deploy tree has not been populated yet — step 2 stopped before that. This deploy does it: the
tree sync, then the ciphertext copied in from `../dibbler-secrets`, then the schema.

```bash
export SOPS_AGE_KEY_FILE=~/dibbler-age-key.txt
scripts/deploy.sh
```

If Postgres is already running you can bring up one service at a time instead, but on a cold start
the orchestrator would boot before its tables exist, so start with the whole stack:

```bash
scripts/secrets.sh deploy postgres
```

Wait for the initdb scripts to finish, then confirm:

```bash
docker logs dibbler-postgres 2>&1 | grep -E "0098_seed_first_admin|database system is ready"
```

You should see both. If the volume already existed, neither appears and **no** migration ran — that
is the "existing deployment" case, not this document.

Spot-check the schema and the first user:

```bash
docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler -c \
  "select count(*) as tables from information_schema.tables where table_schema='public';"
docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler -c \
  "select user_id, name, email, is_admin from users order by user_id;"
```

Expect exactly two users: the non-human `system` row and your first admin. The table count changes as packages are added, so assert the shape, not a number — the deployment's cold-start check does exactly that against a throwaway database.

## 5. Signing in the first time

Two paths, and the first boot can satisfy either.

**Bearer key** — the `key:user_id` pair you wrote into `DIBBLER_API_KEYS` in step 3. The seeded
admin's `user_id` is fixed at `00000000-0000-0000-0000-000000000001` precisely so this works without
reading anything out of the database first. Paste the key into the frontend's unlock screen; it is
kept in that browser's `localStorage`. This path also covers Open WebUI, `dibbler`, and scripts.

**Cloudflare Access** — if `DIBBLER_ACCESS_TEAM_DOMAIN` and `DIBBLER_ACCESS_AUD` are set, a
request carrying a valid `Cf-Access-Jwt-Assertion` resolves by email. The address must be admitted by
the Access application *and* match `users.email`. The seeded admin has the email you gave as
`DIBBLER_FIRST_ADMIN_EMAIL`; everyone after that is added in Settings → Users
(`db/README-users.md`).

Cloudflare Access is entirely optional. Skipping it leaves the bearer-key path, which is what
Open WebUI and `dibbler` use regardless.

## 6. Start the rest and finish configuring in the UI

```bash
SOPS_AGE_KEY_FILE=~/dibbler-age-key.txt scripts/secrets.sh deploy
```

Then, signed in as the first admin:

1. **Settings → Connections** — confirm the seeded connection is active, or add/activate one. This
   is the live registry; `DIBBLER_LLM_PROFILES` is never read again.
2. **Settings → Household → provider credentials** — rotate the LLM/embeddings keys you seeded from
   env into the encrypted store, and set the timezone. From here the keys are write-only
   (`docs/principles.md` §12).
3. **Settings → Users** — add the other workspace members by Google address, and mark who is an
   admin. While nobody is marked, *every* member is an admin, so this is worth doing early.
4. **Settings → Integrations** — the Google OAuth *application* client id, plus the read-only
   Cozi/Outlook ICS feeds if you use them. The client secret is the write-only
   `google_calendar_client_secret` in the Shared credentials table. Then each member connects
   **their own** Gmail, Google Calendar, Notion and GitHub under **Settings → My settings**. All
   optional. If the Google OAuth consent screen is still in Testing mode, add every member as a
   test user; a published app needs no per-member test-user step (an unverified app may still show
   Google's warning screen and a user cap until verification completes).
5. **WhatsApp (optional, per member)** — set `DIBBLER_WHATSAPP_BRIDGE_TOKEN` in the stack secrets
   and deploy; the `whatsapp-bridge` service starts with the stack. Each member then connects from
   **Settings → My settings → WhatsApp** with a pairing code. The archive is RLS-scoped to them.
   See `docs/whatsapp.md`.

## 7. The age key

`~/dibbler-age-key.txt` now decrypts `secrets.enc.env` **and** every backup this stack will ever
produce. Keep a copy off this host — a stolen host should not yield a readable backup. Keep a second copy off this host: a recovery email or a printed copy is enough.

The ciphertext itself lives in the private `../dibbler-secrets` repo you created in step 3. It is
**not** in this repository, and it should not go into a fork or a public mirror of it. `deploy.sh`
copies it into the deploy tree on every deploy, so the secrets repo is what you keep backed up and
pushed; the deploy-tree copy is disposable.

Losing the key means losing the ability to decrypt backups, not just future ones. There is no recovery
path — that is the point of it.

If you keep more than one key (for example a separate backup key), record each key's public half —
`age-keygen -y` prints it — so you can check a copy survived an email or a photocopy intact.

Pass the key to deploys with `SOPS_AGE_KEY_FILE`. The default location under the workspace is a
plaintext copy; treat that copy as a working key and the email/paper copy as the one that survives.

## 8. Offsite backup (optional, but decide now)

Leaving `DIBBLER_BACKUP_S3_*` / `DIBBLER_BACKUP_AGE_PUBLIC_KEY` unset is safe: the `backup`
container notices and idles rather than crash-looping, and the frontend shows a "backup isn't
configured" warning. Until they are set, the only copy of the database is the Docker volume.

The backup service bind-mounts the deploy tree's `secrets.enc.env` copy. `scripts/secrets.sh`
passes its absolute path as `DIBBLER_BACKUP_SECRETS_PATH`, and the compose default is
`./secrets.enc.env` relative to the deploy tree, so a normal deploy needs nothing. If you run
Compose by hand from somewhere else, or keep secrets outside the deploy tree, set
`DIBBLER_BACKUP_SECRETS_PATH` to that absolute path first — an unresolved path becomes a phantom
empty directory and the backup container fails.

---

## Troubleshooting a cold start

Before trusting a fresh install, the schema can be proven against a throwaway database: the
release's `scripts/release/verify-baseline.sh` builds the initdb path and the migration replay and
compares them. That check belongs to the release, not to a running deployment; the symptoms below
are what a cold start looks like when something is missing.

| Symptom | Cause |
|---|---|
| `network traefik-net declared as external, but could not be found` | step 1 skipped |
| Compose: `required variable X is missing a value` | a `${VAR:?set in .env}` value is unset in `secrets.enc.env` |
| Orchestrator exits: `no LLM connections are configured` | `DIBBLER_LLM_PROFILES` unset on a cold start (step 3) |
| No tables, no `0098` log line | the volume was not empty — the initdb scripts never ran. Wipe the volume (`docker volume rm dibbler-pgdata`) only if you are genuinely starting over |
| Frontend sits on the unlock screen forever | no valid key in `localStorage` and no Access identity. Check the pair in `DIBBLER_API_KEYS` matches the seeded `user_id` |
| Authenticated but every page is empty and Settings shows no members | the key's `user_id` has no `users` row. The map grants a scope; the row is what the data belongs to |
| `sops: command not found` | `PATH` not exported (step 1) |

The last two are the same confusion in different clothes: **a key authenticates a `user_id`, it does
not create one.** `/v1/whoami` resolving to a UUID with no `users` row is a valid session against an
empty scope, not an error — which is why the seed exists.

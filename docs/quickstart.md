# Quickstart compose stack

For a local, self-contained Dibbler without the production Traefik/backup/secrets setup, use
`docker-compose.quickstart.yml` through `scripts/quickstart.sh`.

It runs Postgres, the document and Python sandboxes, and the orchestrator. It has no fixed
container names, so it can run alongside another stack; its project name defaults to
`dibbler-quickstart`. The production `docker-compose.yml` remains the reference deployment file.

## 1. Configure

```bash
cp .env.quickstart.example .env
$EDITOR .env
```

Fill in the required values, especially:

- `DIBBLER_PG_SUPERUSER_PASSWORD`, `DIBBLER_APP_PASSWORD`
- `DIBBLER_FIELD_ENCRYPTION_KEY` (keep it; changing it makes stored secrets unreadable)
- `DIBBLER_API_KEYS` (`key:user_id`; the default user id is the seeded first admin)
- `DIBBLER_ADMIN_API_KEY`
- `DIBBLER_LLM_PROFILES` and `DIBBLER_LLM_ACTIVE_PROFILE`

Generate random values with `openssl rand -base64 32`.

## 2. Add plugins (optional)

In-tree plugins are always included. A package checked out in its own repo is linked with
`scripts/link-dropin.sh`; `scripts/quickstart.sh` stages the tree with those links dereferenced
into the build context, then the image builds the plugins.

To leave specific linked plugins out:

```bash
DIBBLER_QUICKSTART_EXCLUDE_PLUGINS=us-expat-tax scripts/quickstart.sh up
```

## 3. Start, inspect, stop

```bash
scripts/quickstart.sh up       # stage, build and start in the background
scripts/quickstart.sh logs
scripts/quickstart.sh ps
scripts/quickstart.sh down
```

The UI listens on `http://127.0.0.1:8787` by default (`DIBBLER_QUICKSTART_BIND` /
`DIBBLER_QUICKSTART_PORT`). The one-shot `migrate` service applies any pending core or package
migrations before the orchestrator starts.

The quickstart leaves out the production backup sidecar and the optional WhatsApp bridge is behind
`COMPOSE_PROFILES=whatsapp` (start with `COMPOSE_PROFILES=whatsapp scripts/quickstart.sh up` after
setting `DIBBLER_WHATSAPP_BRIDGE_TOKEN`). External services such as the Manga source engine are
deployment-specific and not part of this file.

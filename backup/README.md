# Dibbler — Offsite Backup & Restore

What the `backup` service (`docker-compose.yml`) does every night: `pg_dump` the whole database,
tar the per-user document git repos, copy in `secrets.enc.env`, bundle the three into one archive,
encrypt it with `age`, and push it to whatever S3-compatible bucket `DIBBLER_BACKUP_S3_*` points
at (`.env.example` has the vars; Cloudflare R2 today, but nothing here is R2-specific — see
`backup.sh`).

Trigger a run on demand instead of waiting for cron: `docker exec dibbler-backup /backup.sh`

## What a backup does *not* cover

The `age` **private key** that decrypts every backup (and `secrets.enc.env`) is deliberately never
on this host — see the deployment's private secrets runbook. Losing that key means losing the ability
to read every backup this service has ever produced, not just future ones. Keep it somewhere
durable and outside this host, independent of everything else here.

## Restoring a full account

You need: the `age` private key, and a fresh host with Docker + this repo checked out (or
`stacks/dibbler/` recreated per the deployment's workspace/stacks split).

1. **Fetch and decrypt the bundle** (pick the object you want from the bucket — object keys are
   `<BACKUP_OBJECT_PREFIX>/<UTC timestamp>.tar.age`, where the prefix is the stack's own
   `BACKUP_OBJECT_PREFIX` (`dibbler` here; `bigimagine` for that stack — the two share the bucket
   and are kept apart only by the prefix, never by a shared key space):
   ```
   age -d -i /path/to/backup-key.txt dibbler-<timestamp>.tar.age | tar -xf -
   ```
   This produces `postgres.dump`, `documents.tar.gz`, and `secrets.enc.env` in the current
   directory.

2. **Bring up Postgres only**, empty, then restore into it:
   ```
   docker compose up -d postgres
   docker exec -i dibbler-postgres pg_restore -U dibbler_admin -d dibbler --clean --if-exists < postgres.dump
   ```
   `--clean --if-exists` makes this safe to run against a database that already has the
   `docker-entrypoint-initdb.d` migrations applied (a fresh volume runs those on first boot) —
   it drops and recreates each object before restoring it, rather than erroring on conflicts.

3. **Restore the document repos** into the named volume:
   ```
   docker run --rm -v dibbler-documents:/documents -v "$PWD":/backup alpine \
     tar -C /documents -xzf /backup/documents.tar.gz
   ```

4. **Restore secrets and decrypt to `.env`**:
   ```
   cp secrets.enc.env stacks/dibbler/secrets.enc.env
   sops --input-type dotenv --output-type dotenv --decrypt secrets.enc.env > stacks/dibbler/.env
   ```

5. **Bring up the rest of the stack**:
   ```
   docker compose up -d --build
   ```

Verify against `docs/spec.md` for anything that's drifted since this
runbook was written — restoring is rare enough that it's worth a sanity pass before trusting it
blind.

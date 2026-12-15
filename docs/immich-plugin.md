# Immich plugin — design outline

*Planning document, 2026-11-23. Not built. This is the shape and the trust model, not a spec.*

## The goal

Make a self-hosted Immich the deployment's photo library, with Dibbler as the reasoning and
verification layer on top. Google Photos stays in parallel until Immich has earned trust; nothing
depends on Google's API being willing to hand over a library.

Two separate products, deliberately:

- **Immich stack** — its own compose stack (`stacks/immich`), its own Postgres, its own storage.
  It owns the bytes and the timeline. It is not part of Dibbler's stack and does not need Dibbler
  to run.
- **`plugins/immich`** — a BB add-on that talks to Immich over HTTP. It owns no photos and no
  schema. Turning it off leaves Immich working and Dibbler otherwise unchanged.

That split is what makes the plugin "standalone": it is a client, like the GitHub and Google Drive
packages, not a second home for the library.

## What the plugin is for

Immich already has a good browser. Rebuilding it inside BB would be waste. The plugin earns its
place by doing the things Immich does not:

1. **Conversational access.** "What did we photograph in Kyoto?", "the receipt for the fridge",
   "who was at the birthday" — search that can combine photo metadata with notes, calendar and
   email.
2. **Review and classification.** Send an asset through BB's vision pipeline: receipts into the
   shopping ledger, documents into Documents, scenes into a caption or a note. Immich stores; BB
   interprets.
3. **Cross-domain links.** Attach an asset to a note, a calendar event, a person, a recipe.
4. **Trust.** Storage headroom, backup age, failed jobs, offline assets and duplicate bytes in one
   place, with a plain answer to "is my library safe?"
5. **Migration verification.** After a Takeout import, prove that counts, dates, places and albums
   arrived — not just that the command exited zero.

## Configuration

Declared through the package's `info.config`, so the central credentials list and the Extensions
form already know about it.

| key | kind | scope | purpose |
|---|---|---|---|
| `immich_base_url` | text | household | e.g. `http://immich_server:2283` for server-to-server. Not a secret. |
| `immich_public_url` | text | household | e.g. `https://photos.example.com`, used only to build links a browser can open. |
| `immich_api_key` | secret | member | that member's own Immich API key. Encrypted, RLS-scoped, write-only. |
| `immich_admin_api_key` | secret | household | optional; server-wide health/jobs/statistics. Admin-owned, never used for a member's library. |
| `immich_write_enabled` | toggle | member | off by default. Albums, favourites, archive, trash. |

Per-member keys are the same decision as Gmail and Calendar: one person's library is not another's
to read. A household admin key exists only for the server surface, and the plugin must not use it to
enumerate members' assets.

## Tools

Read (work as soon as a key is present):

- `immich_get_storage` — disk size/used/available, asset counts, bytes by type, trash size.
- `immich_get_health` — server version, job queue counts, failed jobs, offline assets.
- `immich_search_assets` — metadata search (date range, person, place, camera, album, type,
  favourite, filename) and semantic search (Immich's CLIP index).
- `immich_get_asset` — EXIF, people, albums, dimensions, favourite/archive state, public link.
- `immich_list_albums` / `immich_get_album` — albums, counts, covers.
- `immich_list_people` — named people and asset counts.
- `immich_get_duplicates` — duplicate groups and reclaimable bytes.
- `immich_get_largest_assets` — the storage-hog answer.

Write (through `immich_write_enabled`, checked before any call):

- `immich_create_album`, `immich_add_to_album`, `immich_remove_from_album`
- `immich_set_favourite`, `immich_archive_asset`, `immich_trash_asset`
- `immich_update_description`

None of these deletes permanently. Immich's trash is the normal removal path; the plugin does not
offer a permanent delete, because the library is the one thing a chat mistake must not be able to
destroy.

## Routes and panel

- `GET /v1/immich/overview` — connection, version, storage, counts, jobs, backup status.
- `GET /v1/immich/asset/:id/thumbnail` — a proxy so the browser never sees the API key.
- `GET /v1/immich/backup-status` — read from a status file written by the host backup job.
- `POST /v1/immich/settings` — the write switch.

Extensions panel: connection state, account, storage bar, library counts, last backup and its age,
failed jobs, offline assets, duplicate bytes, write toggle, and a link to Immich. One screen that
answers "is this safe?".

A dedicated Photos tab is deliberately not in the first pass. If browsing inside BB proves useful,
the package can add a view later without a core change.

## The trust model

Immich is the source of truth for media; BB is the index and the watchdog. That only works if the
bytes are actually backed up and the backup is verified, so trust is a first-class feature:

- **Library and DB live on different failures.** Originals on the dedicated photo disk; Immich's
  Postgres on the internal SSD. A full photo disk must not take the database with it.
- **A second copy, off the same physical SSD.** Until an external drive arrives, a restic repo to
  Cloudflare R2 or Backblaze B2. A directory on the same pool is not a backup.
- **Nightly job outside BB:** `pg_dump` the Immich database, snapshot the library with restic,
  `restic forget --prune`, `restic check`, then write `backup-status.json` (last run, snapshot id,
  bytes, result). The plugin reads that file; it never runs `restic` or `pg_dump` itself.
- **The panel reports age, not intention.** "Last verified backup: 3h ago, 94.2 GB, 18,402 assets"
  is the claim. A green badge with no timestamp is not.
- **A restore drill is part of done.** Restore one asset and the database into a scratch directory,
  and record it. A backup nobody has restored is a hope.
- **Watch the failure modes that actually happen:** disk full, a failed thumbnail/ML queue, assets
  showing offline after a move, and duplicates eating space.

## Migration and the parallel run

- **One-time:** Google Takeout, ZIP, 50 GB parts → `immich-go upload from-google-photos` on the
  host. It reads the JSON sidecars and keeps dates, GPS and albums. Not a plugin tool: it needs the
  ZIPs and a shell, and it is a one-off.
- **Ongoing:** Immich's mobile app backs up the phone directly. Google Photos can keep doing the
  same in parallel for as long as you want. Nothing in this design requires deleting from Google.
- **Verification, not vibes:** after the import, compare Takeout sidecar counts against Immich's
  asset count, spot-check the oldest and newest dates, and confirm albums. The plugin can expose a
  `verify` route that reads a Takeout manifest and reports mismatches.
- **What cannot be automated:** Google removed library-wide read in 2025 and offers no delete API.
  There is no loop where BB pulls the whole library and deletes it from Google. The honest flow is
  export → import → a human decides when to clean up Google.

## Phases

1. Read-only: config, client, storage/health/search/albums/people, overview route, panel.
2. Write surface: album/favourite/archive/trash behind the switch, thumbnail proxy.
3. BB bridge: review an asset through vision, attach an asset to a note/event/person, cross-domain
   search.
4. Trust: backup status, offline/duplicate reporting, Takeout verification route.
5. Optional: a Photos tab, if the panel is not enough.

## Non-goals

- No photo bytes in Dibbler's Postgres.
- No permanent delete from chat.
- No attempt to bypass Google's 2025 API restrictions.
- No duplicate photo UI; Immich owns the timeline.

## Human setup (the parts code cannot do)

1. **New virtual disk** — 1 TB on the `bigssd` thin pool, attached to the Ubuntu VM, ext4, mounted
   `/mnt/photos` with `nofail`.
2. **Immich stack** — deploy from `stacks/immich` with `UPLOAD_LOCATION=/mnt/photos/immich` and the
   DB on `/var/lib/immich/db-v3`.
3. **Accounts and keys** — create the deployment accounts, then a read-only API key per member for
   BB; an admin key only if the health surface needs it.
4. **Backup target** — R2/B2 bucket (or an external drive) and a nightly job that writes
   `backup-status.json`.
5. **Ingress** — `photos.example.com` (and optionally `immich.example.com`) through the tunnel to
   `http://traefik:80`, behind Cloudflare Access like the rest.
6. **Enable the plugin** — Settings → Plugins → Immich, then Extensions → Immich → paste the key.

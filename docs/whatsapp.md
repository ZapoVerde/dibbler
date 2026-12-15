# WhatsApp archive

A read-only, searchable copy of **one member's own** WhatsApp account inside Dibbler. The phone
remains the source; Dibbler becomes the index you can ask questions of ("what did the plumber
quote us?", "what's the wifi password Sarah sent?").

This is deliberately **not** a chatbot in WhatsApp. There is no send path at all — not even to
yourself.

## Per member, not per household

WhatsApp accounts are people, so this is a per-member integration in the same sense as the GitHub
PAT and the per-member Gmail/Calendar/Notion connections — unlike a deployment-wide notification
topic, which every member's push would share.

- **One bridge service, one session per member.** `whatsapp-bridge` is part of the root stack; each
  member creates their own session inside it from **Settings → My settings → WhatsApp**. There is
  no per-member container, environment file or terminal step.
- **Onboarding is a pairing code in the app.** Enter your number, get an eight-character code, type
  it on the phone via WhatsApp → Settings → Linked devices → Link a device → Link with phone
  number instead. The panel polls until the session opens.
- **Every archive table carries `user_id`** under forced RLS. `search_whatsapp` runs as the
  caller, so a chat can only ever see the connecting member's messages. The status route is also
  user-scoped: there is no admin view of another member's connection state, and no fallback to
  "the owner's" account.
- **The plugin registers for everyone**, connected or not. An unconnected member gets empty
  results, not a broken tool — the same choice `plugins/github` makes for a missing token.
- **Group chats are duplicated, not shared.** If two members are in the same group, each session
  archives its own copy from its own account, scoped to that member. That is correct: they each
  received those messages, and neither can read the other's copy through the platform.
- **The SQL agent is deliberately excluded.** `dibbler_agent` gets no grant on these tables, so
  one member's `run_sql` cannot read another member's messages.

## Shape

```
Settings panel ──POST /v1/me/whatsapp/link──▶ orchestrator ──▶ bridge control API
      ▲   (pairing code)                                         │
      │                                                          ▼
      └────────────── status ───────────────────────────  Baileys session per member
                                                                 │
WhatsApp ──messages.upsert (notify only)─────────────────────────┘
                                                                 │
                    POST /v1/internal/whatsapp/ingest  ◀──────────┘
                                   │
                                   ▼
                    plugins/whatsapp  (RLS-scoped writes)
                                   │
                    search_whatsapp / get_whatsapp_thread
```

The bridge is a sidecar, not a plugin, because it owns live protocol sessions. It reaches Dibbler
through an internal HTTP route authenticated with a shared bridge token, never the database
(`docs/principles.md` §7). The plugin owns all SQL. The app→bridge direction carries only the
caller's server-resolved `user_id` in the path; no request body can name another member.

## Why a separate corpus

Messages are captured, not authored. They are other people's words, and they must not:

- enter the notes taxonomy or note search,
- be folded into household memory,
- be injected into a chat's context unless the model explicitly calls `search_whatsapp`.

Keeping them in their own tables makes that boundary structural rather than a convention.

## Data model

Migration: `db/migrations/0101_whatsapp_archive.sql`.

| Table | What it holds |
|---|---|
| `whatsapp_chats` | One row per JID: kind (`dm`/`group`/`self`), title, participant count, last activity |
| `whatsapp_messages` | Message rows, unique on `(user_id, wa_message_id)`, with a generated `search` tsvector |
| `whatsapp_media_extracts` | OCR/vision/document text, unique on `(message_id, kind)` — empty until phase 2 |
| `whatsapp_links` | Link-preview url/title/description (WhatsApp sends these with the message) |

All four carry `user_id`, force RLS, and use the standard `user_scoped` policy. `dibbler_agent`
is granted nothing: these are other people's messages, not a corpus the SQL agent should see.

`whatsapp_messages` stores text plaintext so the generated tsvector can be indexed. That matches
`chat_messages`; it means the protection boundary is RLS plus disk/backup encryption, not
`fieldCipher.ts`. Anyone who can read the database or a backup can read the archive — the same
key-holder caveat as every other plaintext column, stated here because message content is more
sensitive than most.

Edits update body/caption and stamp `edited_at`. A revoke arrives as `deleted: true` with no body:
the row stays, `deleted_at` is stamped, and the thread keeps its shape.

## Tool contracts

### `ingest_whatsapp_messages`

Machine-only and **hidden** from the model manifest, tool discovery and the OpenAPI spec. The
bridge posts batches to `POST /v1/internal/whatsapp/ingest` with the shared bridge token and the
session's `user_id`; that route runs this same hidden tool through `invokeTool`, so validation and
RLS scoping are identical to every other write. A conversation cannot see or choose it, so it
cannot fabricate messages into its own archive. Batch limit 200. Shape:

```json
{
  "messages": [{
    "wa_message_id": "wamid...",
    "chat": { "wa_chat_id": "1555...@s.whatsapp.net", "kind": "dm", "title": "Sarah" },
    "sender_jid": "1555...@s.whatsapp.net",
    "sender_name": "Sarah",
    "from_me": false,
    "sent_at": "2026-10-20T09:00:00.000Z",
    "kind": "text",
    "body": "the plumber quoted 480 all up",
    "caption": null,
    "quoted_wa_message_id": null,
    "media": null,
    "link": null,
    "is_bot": false,
    "deleted": false
  }]
}
```

Returns `{ stored, chats }`. Idempotent on `(user_id, wa_message_id)`.

### `search_whatsapp`

`{ query?, chat_id?, since?, until?, limit? }`. `websearch_to_tsquery` syntax: quoted phrases,
`OR`, `-exclusion`. Empty query browses recent messages. Returns ranked hits with chat title,
sender, timestamp, body and a highlighted `snippet`. Bot messages and tombstones are excluded.

### `get_whatsapp_thread`

`{ chat_id, before?, limit? }`. Returns chat metadata and messages oldest-first, including
tombstones (`deleted: true`). `before` is the paging cursor — pass the oldest `sentAt` from the
previous page.

## Bridge safety invariants

Encoded in `bridge/whatsapp/`, not just documented:

| Risk | Guard |
|---|---|
| Sending anything at all | No send function exists in the session module; the control API exposes only status, link and disconnect |
| Acting on another member's session | The app passes only the caller's server-resolved `user_id`; the bridge has no list-all route and the app has no cross-member status route |
| Blue ticks to contacts | `readMessages` is never called |
| Phone notifications suppressed | `markOnlineOnConnect: false` + periodic `presence: unavailable` |
| Year of history replayed as live | `syncFullHistory: false`, `WA_BACKFILL` off by default, 5-minute freshness window |
| Duplicate rows on retry | Upsert on `(user_id, wa_message_id)` |
| OTPs archived forever | Keyword-scoped redaction at the bridge before ingest |

## History, media and voice

**History is partial.** WhatsApp syncs roughly 90 days to a year when you link a device, then
50 messages at a time per chat on demand, then live. Older history requires a manual per-chat
export; it does not come through this pipe. Treat the archive as "from now on, plus a year-ish".

**No media bytes.** Images, video, documents and voice notes store metadata and captions only.
Media expires from WhatsApp's servers, so a pointer is not durable, and your phone already holds
the file. `media_state` records `skipped` (the default), `available`, or `expired`. Consequence:
an uncaptioned image is invisible to search.

**Voice notes are rows, not transcripts.** `kind: voice`, duration, no audio. Adding Whisper later
is an extract row plus a backfill job, not a schema change.

**Phase 2 (designed, not built):** transient image/document extraction — download at ingest, OCR
or vision, store `whatsapp_media_extracts.text`/`summary`, discard the bytes. Search already joins
that table, so it starts working the day extraction lands. Receipts and screenshots are the
highest-value case.

## The Messages tab

Not built in this phase. Per §5 the conversation surface comes first: once the archive exists,
`search_whatsapp` answers questions without any new UI. A dedicated tab would need read-only HTTP
routes (the current data surface is tools only) and should be built as a separate vertical slice:
search box, chat/date filters, result list, thread view, and a connection status page.

## Operations

Once per deployment:

1. Apply `0101_whatsapp_archive.sql` by hand (this directory is not re-run on an existing volume).
2. Set `DIBBLER_WHATSAPP_BRIDGE_TOKEN` in the stack secrets (`openssl rand -hex 32`) and deploy.
   Compose starts `whatsapp-bridge`; unset is a supported state that reports "not configured".
3. Optionally set `WA_BACKFILL=true` if the first-link history replay should be archived.

Per member, no terminal step:

1. **Settings → My settings → WhatsApp**, enter the phone number with country code, press
   **Connect WhatsApp**.
2. On the phone: **WhatsApp → Settings → Linked devices → Link a device → Link with phone number
   instead**, then type the code shown in the panel.
3. The panel polls and flips to Connected. Disconnect is the same page.

Operational facts that will bite:

- All linked devices log out if the member's primary phone is not opened for **14 days**; linked
  devices also drop after **30 days** of their own inactivity. The panel then shows Logged out and
  asks for a new code.
- Four linked-device slots per account; each session uses one.
- `/data/<user_id>` on the `dibbler-whatsapp-auth` volume is a credential. Losing it means that
  member re-pairs; leaking it means someone else can act as their linked device. Back it up
  encrypted. The nightly offsite backup currently covers Postgres, documents and secrets but not
  this volume, so re-pairing is the recovery path today; the archive itself is unaffected because
  it lives in Postgres.
- The bridge needs no public ingress, no Traefik route and no Cloudflare Access bypass. Only the
  orchestrator reaches it, on the compose network.
- The status and disconnect routes are user-scoped; there is deliberately no admin view of another
  member's connection.

## Verification

`plugins/whatsapp/scripts/verify-whatsapp.mjs` proves the loader contract, validation, user
scoping, upsert idempotency, tombstone handling, search mapping and thread ordering against a
strict fake pool. The route layer is exercised by the orchestrator's own HTTP routing verification
and by TypeScript's contract on `HttpServerDeps`. Neither proves the Baileys session: that needs a
real pairing, and the checklist is in `bridge/whatsapp/README.md`.

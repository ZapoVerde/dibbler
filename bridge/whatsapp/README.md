# WhatsApp bridge

One service for the whole household, holding **one WhatsApp linked-device session per member**.
It is deployed with the root stack; onboarding, status and disconnect are all in
**Settings → My settings → WhatsApp**. There is no per-member container, environment file or
terminal command.

**Read [../../docs/whatsapp.md](../../docs/whatsapp.md) first** — data model, history limits,
per-member isolation and the archive's read-only contract.

## What it is

A small HTTP control service in front of Baileys:

```
Settings panel ──POST /sessions/:userId/link──▶ bridge ──requestPairingCode──▶ phone
                ◀──code──────────────────────────┘
WhatsApp ──messages.upsert──▶ bridge ──POST /v1/internal/whatsapp/ingest──▶ orchestrator
```

- `GET /sessions/:userId` — that session's state, linked JID and last-seen.
- `POST /sessions/:userId/link` `{phone_number}` — creates the session and returns an
  eight-character pairing code.
- `DELETE /sessions/:userId` — logs out and deletes that session's auth directory.
- `POST /sessions/:userId/send` — not implemented, on purpose. The bridge is read-only.

The orchestrator is the only caller, authenticated with `DIBBLER_WHATSAPP_BRIDGE_TOKEN`. The
same token authenticates the bridge's ingest calls back to the orchestrator. There is deliberately
no route that lists sessions: a member's connection state is theirs, and the app has no
cross-member view.

## Safety invariants

- **Read-only.** There is no `send(jid, text)` in the session module. No blue ticks either:
  `readMessages` is never called.
- **No presence theatre.** `markOnlineOnConnect: false` plus periodic `presence: unavailable`
  keeps the member's phone receiving its own notifications.
- **No history flood.** `syncFullHistory: false` and `WA_BACKFILL=false` ignore the first-link
  replay. Set `WA_BACKFILL=true` deliberately if you want it.
- **No media bytes.** Images, video, documents and voice notes keep metadata and captions only.
- **Idempotent ingest.** Retries are upserts keyed on the WhatsApp message id.
- **OTP redaction.** Keyword-scoped codes are redacted before they leave the bridge.

## Configuration

The service is configured by the root `docker-compose.yml`. The operator sets one secret:

| Variable | Meaning |
|---|---|
| `DIBBLER_WHATSAPP_BRIDGE_TOKEN` | Shared by both directions. Generate with `openssl rand -hex 32`. |

Unset is a supported state: the service stays up, logs that WhatsApp is disabled, and the app
shows "not configured" rather than failing.

Internal defaults (not operator-editable unless you change compose): `DIBBLER_BASE_URL`,
`WA_AUTH_ROOT=/data`, `WA_PORT=8791`, `WA_LOG_LEVEL=info`, `WA_BACKFILL=false`, `WA_BATCH_MS`,
`WA_BATCH_MAX`, `WA_QUEUE_MAX`.

## State

`/data/<user_id>/` is a Baileys auth directory, one per member, on the
`dibbler-whatsapp-auth` volume. It is a **credential**: losing it means that member re-pairs;
leaking it means someone else can act as a linked device. Back it up encrypted.

On boot the service scans the volume and reopens every saved session. A session that was logged
out deletes its directory and reports `logged_out`; the member connects again from Settings.

## Operational reality

- WhatsApp logs out all linked devices if the member's primary phone is not opened for **14 days**;
  linked devices also drop after **30 days** of their own inactivity.
- Four linked-device slots per account; each member's session uses one.
- Pairing codes expire quickly. The Settings panel can request a new one; the old code stops
  working.
- Linking syncs roughly 90 days to a year, not the full archive. See `docs/whatsapp.md`.

## Verification checklist after a member connects

1. The Settings panel flips from "Waiting for the code" to "Connected".
2. Send yourself a message; `search_whatsapp` with no query returns it.
3. Receive a DM; sender and chat title look right.
4. Send a message to a friend; it is archived and **no** read receipt was sent.
5. Check the member's phone still receives notifications while the bridge is running.
6. Disconnect in Settings; the session row disappears and reconnecting requires a new code.

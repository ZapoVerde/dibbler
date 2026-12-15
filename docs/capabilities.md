# What Dibbler does

*The capability reference. The README is the pitch; this is the inventory — what is built, what is
designed, and the details behind each claim.*

Status tags: **(built)** is live today, **(designed)** is spec'd but not implemented.
Full detail for anything below is in `docs/spec.md`, section numbers noted where useful.

### Chat & interaction
- Conversational chat via Open WebUI, plus a parallel native frontend tab strip that talks to
  the same tool surface directly, never through Open WebUI (§5, Correction 7).
- Genuine token-level streaming with live reasoning blocks, plus a Stop button that aborts the
  provider call and leaves the old reply intact (`streamingTurn.ts`, `turnAbort.ts`).
- **Durable turns for a persisted chat**: `POST /v1/chat/turns` accepts and answers 202, a server
  worker owns the generation, and the browser only *observes* it. Backgrounding a tab, switching
  apps on a phone, or reloading detaches the observer, not the turn; returning reattaches and
  replays from the last sequence number (`orchestrator/src/io/chatTurns.ts`,
  `orchestrator/src/orchestrator/turnCoordinator.ts`,
  `orchestrator/src/orchestrator/turnLiveProjection.ts`,
  `frontend/src/lib/durableChatTurn.ts`, `db/migrations/0080_chat_turns.sql`). A turn a dead
  process left behind is marked `interrupted` at boot and never silently re-billed. The
  OpenAI-shaped `POST /v1/chat/completions` keeps its connection-scoped behaviour for Open WebUI.
- Message actions: copy, edit-and-rerun, swipe/regenerate an assistant reply, fork a chat from
  any message into a new branch, and delete (§3 additions; `docs/chat-memory.md`).
- Persisted chat history with folders, full-text chat search, and LLM-generated auto-titles.
- Per-chat model **and** connection override, per-chat tool allow-list, and reusable prompt
  presets — all changeable without a restart (§3, "per-chat connection override").
- Ordered prompt stacks: a chat's date, system, memory, and recent-history context assembled in a
  fixed user-authored order, with a per-chat preview of the exact block the model will receive.
- Rolling chat memory: chunk summaries, a per-chat key-ideas digest, explicit
  `recall_chat_history` retrieval, and workspace memory populated only on explicit archive
  (`docs/chat-memory.md`).
- File attachments: PDFs (text layer or OCR for scans), rich documents (docx/odt/rtf/doc via
  doc-sandbox), plain text/code/data, and native image attachments — paperclip, clipboard paste,
  or drag. Images are kept 30 days and replayed to vision-capable models, and `read_image` reads a
  receipt through the Vision pipeline on demand (it works even on a text-only chat model).
- Canvas: a split-screen note panel that opens automatically in Chat when a tool call touches a
  note, so the LLM's edits are visible live (§3, "Canvas").
- Landing Deck: a pinned-notes reference drawer and today's calendar shown above the chat bar
  before the first message of a new chat (§5).
- Per-chat chat backdrop: a quiet, token-derived tint behind the conversation, picked from a
  closed catalogue in the chat settings rail and stored in this browser; off by default
  (`frontend/src/theme/backdrops.ts`).
- Living backdrop: opt-in per chat. The worker asks the default Decision Model whether the visual
  setting changed or is new, has a forced-schema text call name and describe it, then paints a
  Runware/fal/etc. background through the active image connection from a fixed style template.
  Themes and their cursor live in `chat_themes` (db/migrations/0130), images in
  `$DIBBLER_CHAT_IMAGE_DIR/themes`, and the chat canvas shows the current one behind the scrim.
- `get_recent_messages` reads the current chat's stored rows under the caller's scope, and package
  tools receive the same `chatId`; `plugins/chat-muse` is the worked example of a tool that reads
  the current conversation and makes one nested LLM call when asked.
  - Reference Drawer, pinned notes **(built)**.
  - Tier 1 active-focus view (overdue/due-today tasks ranked into one queue) **(designed)**.
  - Scheduled personal checklists **(built)**: a routine can deploy on chosen weekdays inside a
    local wall-clock window (a named window like morning, or exact times such as 09:00–14:00) and
    disappears when that window closes; ticking resets on the next occurrence. Manage them on the
    Checklists page (its Time section) or in conversation; `plugins/checklists` owns the tools and
    `db/migrations/0077_checklists.sql` the tables. The page shows every routine, including paused
    and out-of-window ones, because the brief only ever shows what is live right now.
- Write-time hint and read-time render tick to steer classification/presentation without
  forcing a rigid menu-driven flow (§4).
- Tag-browse fallback: a direct Postgres query on `pinned_tags` when semantic search misses (§4).

### Notes
- Semantic ingestion (`ingest_note`): auto-tagged, categorized, summarized, vector-embedded for
  hybrid search (§6.1).
- Freeform notes (separate from the above, for content a user edits directly): pin/archive
  lifecycle, optional reminder timestamps, Canvas editing (§3 additions).

### Habits and Goals
One top-level workspace with four internal tabs, so these tools don't each occupy the main tab
menu. Checklists is deliberately not one of them — it has its own page below, alongside the
calendar, because a routine is part of the scheduled day rather than a reflection on it.
Urge and Quotes are **private sections**: they exist only for a member granted them on the Users tab
(`users.private_sections`), on a phone as well as a desktop. A desktop additionally asks for the
password set in Settings → Workspace before either opens; a phone skips only that prompt, not the
flag. Everyone else sees just Goals and Postmortem. The flag is deliberately separate from the admin
role: making someone an admin does not hand them another person's private sections. The password is
a privacy prompt for a shared screen, not an access control — quote rows are already RLS-scoped to
their owner, so it guards against a glance, not the API.
- **Urge** — draws one quote from the deck and offers a one-minute timer. Clicking the quote
  expands that episode's main points (from its summary note) directly beneath it, with the full
  transcript available in place — no navigation, so a running timer is never interrupted.
  Completion shows a positive, non-judgmental message and punches the quote; there is no streak,
  score, or failure state. The timer is client-side only; no urge session is stored.
- **Quotes** — a table the user fills by hand, one line per row (quote, key point, or prompt),
  with optional source/tags and a cumulative punch count. The plugin only stores supplied lines —
  no seeding, extraction, or generation path.
- **Goals** — title, optional description, and freeform tags with autocomplete from the existing
  tag vocabulary. A goal has no failure status and is never mutated by a postmortem.
- **Postmortem** — a dated record of a moment that went wrong, linked to a goal the user picks.
  Factors are multi-select (`sleep`, `bored`, `angry`, `other`), with a short “What else?” field
  when `other` is ticked, one free-text note, and an editable timestamp. Alcohol is deliberately
  not a first-class factor: it belongs under `other` if it was part of the mix. Records made before
  that retirement still show their `alcohol` factor, so no history is rewritten. Saving only links
  the record; the goal stays exactly as it was and can collect multiple records over time.
  A neutral patterns strip shows counts by factor, co-occurring pairs, and the goals most often
  involved — no failure rate or score.

### Lists
- Generic list/list-item primitive covering groceries, errands, or any todo list, not a
  shopping-specific schema (§3, "lists/list_items").
- Store-layout aware section ordering: a list can define its own aisle order and items get
  auto-classified into it (§3, "section_order").
- Due dates and priority (P1/P2/P3) on individual items (§3, "action dates & priority").
- Per-member sharing (`0102`): the owner can share a list with chosen workspace members from a
  names-only picker; anyone shared with can add, edit and tick items, while only the owner renames,
  deletes or re-shares the list. Each item records who added and ticked it, and the Lists tab says
  whose list it is when names collide.
- Two-way Notion sync to each member's own Notion workspace, with their own token and data
  source (§6.4).
- A dedicated, reconciled **Shopping** list (`docs/shopping-list.md`): items are products with
  amounts and buying units, not free-text recipe phrases, so garlic cloves + bulbs merge while
  red/brown/spring onions stay separate. Ticked items stay visible for three days, then are lazily
  archived.

### Recipes & meal planning
- Import a recipe from a URL (reads `schema.org/Recipe` structured data first, falls back to LLM
  extraction) or from pasted text (§6.5).
- Conversational authoring: build or edit a recipe turn by turn without a re-extraction call
  (`create_recipe`/`update_recipe`).
- Meal plan entries by date, with a free-text label so an unusual day (e.g. a holiday with three
  meals) isn't forced into a fixed breakfast/lunch/dinner slot.
- Remove a planned meal (from the meal-plan tab, or in conversation), and open a planned recipe's
  original source page in a new tab straight from the meal plan.
- Auto-generate a shopping list from a date range's planned meals, reconciled onto the dedicated
  Shopping list's product vocabulary (buying units, merged amounts, provenance).

### Calendar
- Aggregates read-only Cozi and Outlook ICS feeds alongside native, user-created events in one
  calendar (§6.7).
- Bidirectional Google Calendar sync via OAuth, connected per member: create, edit, and delete
  propagate both ways, with last-write-wins conflict resolution.
- Per-event visibility (`private`/`shared`) gating whether it reaches the shared Google calendar.
- A task or note deadline can be explicitly promoted to a real calendar event, linked back to its
  source row.
- Optional work-calendar privacy masking (`DIBBLER_MASK_WORK_CALENDAR`) replaces Outlook event
  details with a placeholder before they ever reach the database.

### Checklists
- A page per routine: a title, the weekdays it deploys, and a local wall-clock window
  (a named preset like morning, or exact times). Pausing is preferred over deleting when a routine
  is on hold, so its history and items survive.
- Only the routines live right now render on the daily brief
  (`components/DailyChecklists.tsx`), which polls once a minute so a card disappears when its
  window closes and returns at the next occurrence. Ticking is keyed to the occurrence date, so
  next Wednesday starts unchecked.
- Editable here or in conversation via `create_checklist`/`update_checklist`; `plugins/checklists`
  owns the tools and `db/migrations/0077_checklists.sql` the tables.

### Documents & web clipping
- Save authored content or clip a web page (`save_document`/`ingest_url`) into a per-user,
  local git repository, no shared repo, no remote credential to leak (§6.6).
- Web clips go through Readability + Turndown for clean Markdown, with metadata extraction
  (author, site, published date) and normalized heading levels.
- Chunked embeddings per document (heading-aware) for semantic `search_documents`, plus ranked
  full-text search and tag filtering for the in-app search box.
- Read-only in-app viewer; the git repo itself is the edit surface.

### Messages (WhatsApp archive)
- Read-only archive of **each member's own** WhatsApp account: every text message, caption and
  link preview, searchable in conversation (`search_whatsapp`, `get_whatsapp_thread`) and kept in
  its own corpus, never folded into notes or workspace memory. See `docs/whatsapp.md`.
- Per member by construction: one session per person inside the deployment's single bridge service,
  one linked-device slot each, rows RLS-scoped to that member. Onboarding, status and disconnect
  live in Settings → My settings → WhatsApp; there is no shared account and no admin view across
  members.
- Idempotent batched ingest over the existing OpenAPI tool surface, with `user_id` on every
  statement.
- Media is metadata only (type, mime, filename, size, duration, caption) — no bytes, no thumbnails,
  no `mediaKey`; the phone stays the byte store.
- Revokes are kept as tombstones (thread shape preserved, body cleared); OTP-shaped codes are
  redacted at the bridge before ingest.
- The bridge pairs as a linked device, archives new messages, never marks chats read, never
  messages anyone but its owner, and marks bot notifications `is_bot` so search skips them.
- Message history is limited by WhatsApp: roughly 90 days to a year at link time plus everything
  after, not the full archive.
- OCR/vision extracts, embeddings and a Messages tab are **designed but not built** — the
  `whatsapp_media_extracts` table and search join are in place for them.

### Shopping analytics
- Purchase logging (`log_purchase`) feeding a chronological analytics query: average days
  between purchases per item, for restock timing (§6.2).
- Deliberately fed only by explicit `log_purchase` calls. Receipts from Vision land in the
  separate `vision_images` ledger (below) and do **not** feed `get_shopping_patterns` yet —
  that bridge is unbuilt.

### Vision & receipts
- Vision tab (`👁️`): upload a photo of a receipt, document, or scene; images are stored
  content-addressed by SHA-256, so the same photo ingested twice is a no-op.
- Receipt extraction records merchant, merchant category, purchase date, currency, printed
  totals, tax summary, uncertain fields, and per-line items — with pack size kept separate from
  pack quantity so unit pricing stays truthful.
- The harness computes line totals and the balance status itself; an unbalanced receipt is
  stored `flagged`, never rounded into looking clean (§6.11).
- Editable vision prompt, primary/fallback reader selection from each reader's live catalog,
  and per-image token/cost tracking.
- **Named vision connections** (Settings → Connections → Vision): the reader is its own family
  (`vision_connections`), not a borrowed chat model, so the chat connection and its
  receipt reader cannot change each other. Kinds are OpenCode Go (`opencode_go_api_key`,
  subscription), OpenCode Console pay-as-you-go (the same key, the endpoint that serves Gemini 4
  Neon — Go rejects it by name), Google Gemini (`gemini_api_key`) and OpenRouter
  (`openrouter_api_key`). One row is the default; the Vision page may still name a different one,
  and `read_image` and the upload route resolve the same row per call. Stored pointers written
  before the family existed are adopted onto a reader row at boot.
- Named image-generation connections (Runware, fal.ai, Pollinations, OpenAI Images) with an
  active default per purpose (`background`/`portrait`/`bgrm`), exposed to chat as `generate_image`.
- Feed lists images with totals across the whole filter; selecting one shows its line items.
- Ledger tables: `vision_images`, `vision_image_lines`, and the `vision_image_costs` view.
- Chat reach: attach a receipt in Chat (paperclip, paste, or drag) and ask for it to be read —
  `read_image` runs this same pipeline and returns the transcribed lines with the harness's own
  totals, so "what did this meal cost" is answered from the ledger rather than from the model
  eyeballing the photo. It reads through the Vision connection, so it works even when the chat
  model itself cannot see images.
- Chat images are kept for 30 days and replayed to vision-capable models on later turns, under a
  byte budget; anything withdrawn says so instead of being silently dropped. Photos are deliberately
  not in the offsite backup. Aggregate spending queries over the ledger are still unbuilt.

### Routines & timers
- `set_timer` / `cancel_timer` / `list_temporal_state`: server-side focus timers that survive a
  restart and surface in the timer strip (built).
- `schedule_routine` in four schedule kinds — `once`, `daily`, five-field `cron` (so "Mondays",
  "every 30 min in business hours" and "first of the month" all work without a new kind per shape)
  and `interval` (a fixed cadence, phase-preserving so an outage produces one catch-up run rather
  than a burst) — in one of two shapes: a human-facing **alarm** (no reasoning; it pushes through
  the notification package, which has no server configured on this deployment, so an alarm
  currently advances its schedule and delivers nothing) or an **agent routine** that wakes the LLM
  unattended inside a linked chat, inheriting that chat's tools and leaving a real transcript
  (§6.10).
- Per-job and deployment-wide run/token caps, a Settings-tab kill switch, and `'capped'` job state
  distinct from `'cancelled'` (built).
- Every firing records `last_outcome`/`last_output`/`run_count` on its own row, so "why did my 7am
  briefing stop?" is answerable without reading `orchestrator.log`; a failed run arms one bounded
  retry on a backoff (separate from `next_run_at`, so a 429 costs one retry, not the deployment's
  morning), a job that fails repeatedly pauses itself instead of failing forever or looking
  cancelled, and an optional `expires_at` stops a forgotten reminder from asking indefinitely.
- Not yet built: event triggers, and an approval queue for unattended actions
  (`docs/feature-gap-analysis.md`).

### Integrations
- **Google Drive** — per-member OAuth grant with full manage: a storage report (used, limit,
  in-Drive, in-trash, largest files), file search and reading, Google Docs/Sheets/Slides export,
  folders, text uploads, rename/move/trash/delete, and sharing. Reads work on connect; every
  mutation needs the member's own "Allow changes" switch in Settings → Extensions → Google Drive.
  The OAuth app is the deployment's existing Google client (`google_calendar_client_id`/secret), so
  the only console change is one redirect URI: `https://<public-base-url>/v1/admin/google-drive/callback`.
- **Notion** — two-way sync for Lists, per member (their own token and data source), polling
  reconciliation rather than webhooks (§6.4).
- **Google Calendar** — OAuth-based two-way sync, per member (§6.7). Needs
  `DIBBLER_ORCHESTRATOR_BASE_URL` set to the real public hostname and a matching redirect URI
  registered on the OAuth client; each member connects their own Google account in My settings.
- **Web search** — up to three providers behind one tool (Brave, then Tavily, then Exa), tried in
  that order with a per-provider cooldown: a 429 parks one provider for a minute and the next
  answers. Tavily and Exa return extracted page text with each result, so a search often answers a
  question without a page read. Covers recipe discovery, documentation lookup, and general facts
  (§6.8).
- **Read a page** — `read_url` fetches one page through the SSRF guard and returns it as Markdown
  with its title, byline, publication date and an explicit truncation flag. It saves nothing;
  `ingest_url` remains the way to keep a page.
- **Web research** — grounded research via the active **Grounding** connection — Gemini + Google
  Search or Exa `/answer` — for open-ended questions that need several sources weighed; returns a
  cited synthesis. Managed in Settings → Connections → Grounding, so switching provider or model
  is a tab edit rather than a deploy. The shared `gemini_api_key` / `exa_api_key` are configured in
  Settings → Credentials.
- **Weather** — Open-Meteo backed, no API key required (§6.9).
- **GitHub** — read and write, connected per user with a personal access token: repositories,
  issues and pull requests, comments, commits, files, branches, releases, and workflow dispatch.
  Writes are off by default and enabled per user in Settings → My settings → GitHub; the token's
  own scopes remain the hard limit (§6.12).

### Timeline & entities
- **Timeline** tab (`🕐`): a reverse-chronological projection of what happened across calendar, email
  and purchases, grouped by deployment-local day and filterable by kind and subject. A manual
  **Project now** runs the deterministic projector; a background pass runs every five minutes,
  in-core so a disabled add-on's source genuinely does not run. No model authors any part of the
  page. Each event links to the entity it is about.
- **Entity pages**: one page per person or organisation, with aliases, counts by event kind, recent
  events, and — for an organisation — spend by month. A person's page shows last contact. An entity
  is a party that events happen to or about *and* that has no canonical table of its own, so the
  residue is people and organisations rather than notes, recipes or documents; identity is by exact
  normalised alias, never by name. Aliases come in three kinds: email, merchant name, and a plain
  name for a party with no address.
- **The projection is derived and rebuildable** (`docs/spec.md` §6.14): source tables stay canonical
  and are only read; `events` is upserted on `(user_id, source, source_id)` and pruned when a source
  row disappears. Chat can read it all through `list_entities`, `get_entity` and `list_events`.
- **Correction path**: `create_entity`, `add_entity_alias`, `rename_entity` and `merge_entities` — so
  a member can add the person who never emails, give a bare-address sender a real name, or fold the
  duplicate a merchant's spelling variants produced. These write ordinary aliases marked `manual`,
  which is why they survive the next projection: the projector resolves before it creates and never
  overwrites a name. A key already owned by another entity comes back as a conflict naming the
  owner, so the answer can be "merge them instead".
- **Which senders earn a page**: a `promotions` or `social` message still projects an event onto the
  Timeline but mints no entity — a broadcast is not a party in the record — and a role account
  (`noreply@`, `billing@`, `info@`, `order-update@`, `google-noreply@`) becomes an organisation
  rather than a person, so it gets a service history instead of a last-contact date. On this
  deployment's real mail that is 730 entities down to 369, with the 145 that remain actually people.
  Orphan entities the old rules left behind are pruned, but never one a member has renamed or
  created by hand.

### Platform & admin
- **Usage** tab (`📊`): token and reported-cost reporting over the `llm_calls` gate, with a summary
  page first, one page per call kind (Chat / Agent routines / System), and a **Tools** tab over
  `tool_calls` — calls, failures, average/p95 latency by tool, per-day counts, a per-member table on
  the Everyone view, and the most recent invocations. Splits input, cache read,
  cache write, output, and reasoning where the provider reports them, shows per-model totals and
  per-call averages for comparing a model switch, and keeps reported cost separate from tokens when
  a provider reports no charge. Every member sees their own calls with no admin unlock, and can open
  the **Everyone** view with a per-member breakdown — until someone is made an admin on the
  Settings → Users tab (`users.is_admin`), after which deployment-wide usage is limited to the admins.
  The assistant can answer the same questions through the `get_usage` tool, which returns
  aggregates only and never exposes raw calls or chat titles — the SQL agent still has no grant on
  `llm_calls`.
- **Usage → Limits** (admin only): what each AI provider says is left, and where that lands. Reads
  OpenCode Go's rolling 5-hour / weekly / monthly meters, DeepSeek's prepaid balance and
  OpenRouter's spend history and key cap straight from the providers, using the same saved keys
  the LLM uses — nothing extra to configure. Every window is projected forward at the pace observed
  so far and given a verdict (within limits / worth watching / tight / will exceed / exhausted),
  with a runway in days whenever a locally recorded burn rate makes one honest. Providers with no
  key-readable usage API (Gemini, Voyage, OpenAI, OpenDesign) are listed with the reason rather
  than omitted, and every card carries Dibbler's own 30-day call count and reported spend beside the
  account-wide meter — the two are never conflated. One provider's bad key is one card in error;
  the page is cached for a minute and a rotated key clears it immediately.
- Multi-user with Postgres Row-Level Security enforced at the database layer, not just the app
  (§3, Correction 2).
- At-rest field encryption for note content (AES-256-GCM), protecting against a stolen disk or
  leaked backup; not admin-blind, whoever holds the encryption key can decrypt everything (§3,
  Correction 4).
- LLM-agnostic orchestration: named, DB-backed connections managed in Settings → Connections,
  with per-family defaults (chat, vision reading, Decision Models, memory, and image generation)
  as named rows in Settings → Connections, swappable per deployment or per chat, and no
  vendor-specific logic in prompts or tools.
- Settings splits by ownership: every member gets **My settings** (display name, theme, their own
  GitHub connection), which needs no admin key; membership, credentials, connections, memory
  prompts and deployment integrations are admin-only. The static admin key remains the break-glass
  door for a deployment that mis-sets its own flags.
- Provider credential vault (Settings → Workspace): rotate LLM keys (DeepSeek, OpenRouter,
  OpenDesign, OpenCode Go), Voyage embeddings, Cozi/Outlook ICS, Brave, the Google OAuth *client
  secret*, and the ntfy topic without a redeploy (`provider_credentials`, §3). The ntfy topic is
  unset on this deployment: the self-hosted ntfy server was retired, so pushes are off.
- Per-user credential vault (`user_credentials`, §6.12) for secrets that must not be shared across
  the deployment: the GitHub personal access token plus each member's own Google Calendar and Notion
  tokens. RLS-scoped and write-only; no admin route can read them.
- Agent SQL (`run_sql`, `list_tables`, `describe_table`) under a separate least-privilege
  Postgres identity, with a `sql_audit` trail, read-only enforcement under agent routines, and
  recovery checkpoints before mutations (`docs/agent-sql.md`).
- Charts: the model emits a fenced `chart` block (Vega-Lite, inline data); chat and Documents
  render it natively, with no image pipeline and no raw HTML. See `docs/charts-and-analysis.md`.
- Python analysis sandbox (`analyze_data`, optional): one read-only SQL query, a bounded CSV
  handed to an isolated container (pandas/numpy/scipy/matplotlib/altair), stdout plus artifacts
  back. No database, no network, no secrets; output files are RLS-scoped and served through an
  authenticated route. See `docs/charts-and-analysis.md`.
- Offsite backup **(built)**: nightly `pg_dump` plus every user's document repo plus
  `secrets.enc.env`, `age`-encrypted before leaving the host, pushed to an S3-compatible bucket
  (Cloudflare R2 today, provider-agnostic mechanism). See `backup/README.md` for restore.
- Cloudflare Access SSO (Google login) on the one public hostname; every route underneath still
  enforces its own bearer token regardless (§7, Correction 6).

### Not yet built
The full ranked list, rationale, and sequencing live in `docs/feature-gap-analysis.md`.
- Landing Deck Tier 1 active-focus queue (overdue/due-today tasks, ranked) **(designed)**.
- Composite task sort: time bucket first, priority second **(designed)**.
- Universal intake inbox (forwarded email / screenshot / share target → proposed note, task,
  event, receipt, or person) and structured email → action extraction.
- Weekly/monthly routines and event-triggered routines; an approval queue for unattended actions.
- Recurrence and chores on list items.
- People & dates CRM (birthdays, last contact, linked notes) — now buildable on top of the entity
  write path.
- Read tools and spend/subscription summaries over the Vision receipt ledger; bridging receipt
  lines into shopping-analytics restock cadence.
- `search_all`, `find_free_slots`, read-later/highlights, journal/reflection, spaced repetition,
  and voice/PWA capture.
- Saved analysis reports as a first-class record (v1 reuses Markdown documents), and scheduled
  analytical routines that compare against the previous run.

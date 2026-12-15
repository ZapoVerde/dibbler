# Feature Gap Analysis

*Snapshot: October 2026. This is a product/roadmap document, not an architecture contract —
`docs/spec.md` and `docs/principles.md` win where they disagree.*

## Bottom line

Dibbler already has an unusually complete **agentic back end**. The missing value is not another
specialist domain; it is **capture and proactivity**. Dibbler is strong at *ask* and weak at
*intake* and *push*: very little arrives without someone typing, and the system rarely tells the
household what matters today.

Five cheapest, highest-leverage additions:

1. **Action queue + morning/evening briefing** — designed in `docs/spec.md` §5, not built.
2. **Vision-ledger read layer + restock bridge** — receipt data is collected but almost entirely
   unused; `get_shopping_patterns` is still fed only by manual `log_purchase`.
3. **Universal intake inbox** — forwarded email / screenshot / share target → proposed note,
   task, event, receipt, or person.
4. **Recurrence + chores/routines** — timers and agent routines exist; list items are one-shot.
5. **People & dates CRM** — the one household primitive with no home yet. *Unblocked as of
   migration 0144: `entities` now has a write path (`create_entity`/`add_entity_alias`/
   `rename_entity`/`merge_entities`), so a people layer can attach birthdates and relationships to
   an entity instead of needing its own canonical table.*

## 1. What is built today

The canonical inventory lives in `README.md` and `docs/spec.md`. Condensed:

- **Chat** — streaming turns with reasoning, abort/Stop, swipes/regenerate, edit-and-rerun,
  fork/branch, auto-title, folders, chat search, per-chat model/connection/tool allow-list,
  prompt presets and ordered prompt stacks, Canvas, file and image attachments, rolling chat
  memory (`docs/chat-memory.md`).
- **Household domains** — lists (sections/aisle order, priority, due dates, Notion sync),
  calendar (Cozi/Outlook ICS + bidirectional Google OAuth), recipes/meal plans, notes, per-user
  git documents and web clipping, shopping analytics, school (SEQTA), Gmail triage, Vision, and a
  read/write per-user GitHub connector gated by a token and a per-user write switch (§6.12).
- **Automation** — once/daily alarms and agent routines inside a linked chat, per-job and
  household run/token caps, kill switch. Push delivery (ntfy) is built but unconfigured on this
  deployment.
- **Platform** — multi-user RLS, field encryption, encrypted offsite backup, Cloudflare Access
  SSO, agent SQL with audit/recovery, provider credential vault, LLM call gate and cost metering.

## 2. Documentation drift found in this pass

The review that prompted this document also found real staleness. Fixed alongside it:

| Location | Was | Now |
|---|---|---|
| `README.md` | Predated Vision, live Gmail triage, routines, timers, attachments, chat memory, swipes/branching, real streaming; Frontend tab list omitted Meal Plans/Vision; "Not yet built" still listed Gmail as parked | Current inventory; Email/Vision/Routines sections added; current tabs and plugin layout; roadmap points here |
| `docs/spec.md` §6.3 | Email "parked", "no live driver yet" | Built read-only Gmail gateway: search/read, six-bucket classification, five-minute triage, label application, correction history, manual-move reconciliation |
| `docs/spec.md` §6.6 | Heading said offsite backup "not yet built" | Backup is built in `backup/` |
| `docs/spec.md` §6.10 | Real token-level streaming "designed, not built" | Built via `streamingTurn.ts` + `turnAbort.ts`; paragraph rewritten |
| `docs/spec.md` | No Vision/receipt-ledger section | New §6.11 documents `vision_images`/`vision_image_lines`/`vision_image_costs` and its deliberate gaps |
| `docs/spec.md` | No GitHub connector section | New §6.12 documents the read-only, per-user-PAT connector, `user_credentials`, and its deliberate gaps |
| `docs/spec.md` §6.2 | Implied the analytics engine was the only purchase record | States that receipts live in `vision_images` and are not yet bridged into `shopping_logs` |
| `docs/agent-sql.md` Block B | Listed `list_tables`/`describe_table` as not built | Points to Block C.1 where they are built |
| `plugins/email/src/index.ts` | Header called itself the "parked" slice with "no LLM extraction yet" | Describes the live read-only gateway and its five-minute loop |
| `orchestrator/src/orchestrator/emailClassifier.ts` | Said "four" buckets and that nothing is labelled | Six buckets; labelling is `emailApply.ts`'s separate half |
| `orchestrator/src/io/attachments/dispatchExtraction.ts` | Said image support was still waiting on vision | Images deliberately bypass text extraction; Vision owns them |
| `db/migrations/README.md` | Referred to a nonexistent `plugins/vision`; did not mention the duplicate `0060` prefix | Correct location; collision documented without renaming applied migrations |

## 3. Gap map by loop

| Loop | Have | Missing |
|---|---|---|
| **Capture** | Chat, URL clip, file/image upload, email read, school mirror | Forward-an-email inbox, mobile share target, screenshot → action, voice notes, quick-capture hotkey, read-later |
| **Organize** | Auto-tag/summary/embed, document RAG, FTS, chat recall, memory | Unified search across domains, related notes/backlinks, citations, entity links |
| **Act** | Lists with priority/due, reminders, calendar, routines, push | Recurrence, action queue, daily review, habits/chores, time-blocking, free-slot finder |
| **Reflect** | Memory, archive | Journal/daily check-in, mood, weekly review, "on this day" |
| **Money** | Receipt OCR, line items, unit costs | Read tools, spend trends, subscriptions/renewals, price history |
| **People** | School contacts only | Birthdays, gift ideas, last contact, linked notes |
| **Interface** | Responsive web, Open WebUI, push | PWA install/share, voice in/out, widget/glance, wall dashboard |
| **Automation** | Once/daily/cron/interval routines, caps, kill switch, recorded run outcomes | Event triggers, briefing templates, approval queue |

Two disconnections stand out:

- **Receipts ≠ shopping analytics.** Vision writes `vision_images`; `get_shopping_patterns`
  reads `shopping_logs`. Neither knows about the other, so restock prediction is still manual.
- **Email triage ≠ email action.** Mail is classified into buckets but never reduced to the
  *thing to do*. The correction/history/apply loop is already the right approval pattern for
  proposed actions.

## 4. Ranked opportunities

Effort: **S** ≤ 2 days, **M** 3–5 days, **L** 1–2+ weeks for one developer familiar with the code.

| # | Feature | Why it is cheap | AI role | Effort |
|---|---|---|---|---|
| 1 | **Action queue + morning briefing** | Composite sort is fully spec'd; items already carry priority/due; reminders, calendar and routines exist (push delivery is unconfigured on this deployment) | LLM narrates/sequences; ranking stays a pure function | S |
| 2 | **Vision-ledger read tools + spend panel** | `vision_images`, `vision_image_lines`, `vision_image_costs` exist; `read_image` now reads one image on demand from chat (2026-11-05), but no tool answers an aggregate like "how much on groceries this month" | Answer "how much on groceries this month", "is this a good unit price" | S–M |
| 3 | **Bridge receipts → shopping analytics** | `get_shopping_patterns` exists but is starved by manual `log_purchase` only | "You usually buy this every 9 days" | S |
| 4 | **`find_free_slots` calendar tool** | Pure gap computation over `get_calendar_schedule` | "When can we fit the dentist?" — read-only, no new store | S |
| 5 | **`search_all` + command palette** | Fan out to existing note/doc/list/calendar/email search tools | Deterministic merge + LLM synthesis with citations | S–M |
| 6 | ~~**Weekly/monthly routines**~~ **(built)** | `scheduled_jobs` gained `cron` + `interval` kinds (`db/migrations/0152`, `util/cronSchedule.ts`), so weekly/monthly/nth-weekday all work | Weekly review, cleanup, digests are now a `schedule_routine` call | — |
| 7 | **Voice + PWA share target** | Browser Web Speech / `speechSynthesis`; no server work | Voice as capture and hands-free surface | S–M |
| 8 | **Universal intake inbox** | Gmail poll + labels and Vision already exist; every destination tool exists | One forced-schema router: note vs task vs event vs receipt vs person, then propose | **M** |
| 9 | **Email → actions** | Reuse classifier/apply/correct/history pattern; fetch body only for candidates | Proposes tasks/events/purchases with confidence; one-tap approve | M |
| 10 | **Recurrence + chores/routines** | Lists + routines machinery; add recurrence column/table + rollover | Parse "every second Tuesday", assign/rotate, streak commentary | M |
| 11 | **People & dates CRM** | One small table; date math and reminders exist | Birthdays/anniversaries, gift ideas, "last spoke in March" | M |
| 12 | **Journal + weekly reflection + on-this-day** | Reuse `notes` with a journal flag, or one small table | Prompts, mood extraction, resurfacing old notes/docs/receipts | S–M |
| 13 | **Read-later + highlights** | `ingest_url` and documents already exist; add a flag/highlight table | Summary, "what did I save this week", later TTS | M |
| 14 | **Spaced repetition from notes/docs** | Content is already chunked and embedded; SM-2 is a pure function | Generate cards/quizzes, schedule reviews | M |
| 15 | **Subscriptions & bills** | Derive from the Vision ledger + email receipts | Detect recurring merchants, renewal dates, price rises | S–M |
| 16 | **School assessment → task/calendar** | SEQTA assessments + existing promotion patterns | Turn upcoming assessments into study blocks | S–M |
| 17 | **Screenshot/photo → action** | Vision already reads images; add date/task extraction and a share path | "Add this school notice to the calendar" | M |

## 5. If only five get built

1. **Action queue + briefing.** New `get_action_queue` read composing overdue/due-today list
   items, note reminders, and today's events; extend `TodayAgenda` to render it; seed 7am/8pm
   agent routines that narrate and push. Converts Dibbler from pull to push with zero new data.
2. **Vision-ledger read layer + restock bridge.** `get_vision_purchases`, `spending_summary`,
   `price_history`, `restock_due`; write or union receipt lines into the shopping analytics
   feed. This is the only feature where data is already collected and completely unused.
3. **Universal intake inbox.** Watch a dedicated Gmail label, accept share-target text/URL and
   image uploads, and route through one forced-schema call into **proposals** (a tiny table),
   not direct writes. Approve via the existing email-classification apply/correct pattern.
4. **Recurrence + chores.** `list_items.recurrence` (`daily|weekly|monthly|nth-weekday`) or a
   `routines` table; completing rolls forward instead of closing. Optional assignee/rotation and
   streaks on top.
5. **People & dates.** `people` table (name, relationship, birthday, last_contact, notes) linked
   to notes/purchases; `upsert_person`, `get_person`, `upcoming_dates`, `log_interaction`; a
   weekly digest routine. Since 0144 an entity is creatable and correctable by hand, so the cheaper
   shape is now a small `entity_dates` table keyed on `entity_id` rather than a second identity
   table — one identity system, not two.

Honorable mentions that are nearly free: `find_free_slots`, `search_all`, weekly routines,
voice/PWA.

## 6. Deliberately not building

- **Pantry/inventory** — already considered and rejected in the spec; high effort, low signal.
- **Knowledge-graph visualization** — expensive, and the model does not need a graph UI;
  embeddings plus explicit tools already retrieve.
- **Native mobile app before a PWA** — install + share target + voice is most of the value.
- **Email send/auto-reply** — the largest trust/risk surface for the least marginal value;
  draft-only later if ever.
- **Inbound webhooks** — polling is a deliberate security property; keep it.
- **Rewards/allowance gamification** — product-specific, not an AI feature.
- **A second RAG store / vector DB** — §1 already says no.

## 7. Suggested sequencing

- **Week 1** — action queue, briefing routines, weekly schedule kind, `search_all`,
  `find_free_slots` (all read-only and visible).
- **Weeks 2–3** — Vision-ledger tools + restock bridge, voice/PWA.
- **Weeks 4–6** — intake inbox + email actions, recurrence/chores, people.
- **Then** — journal, read-later, spaced repetition.

### Update, November 2026 — display and analysis

The display half of the gap map is now built (`docs/charts-and-analysis.md`): the model can emit a
Vega-Lite `chart` block in any reply or document, and the optional Python sandbox (`analyze_data`)
runs one read-only query, computes over the CSV in an isolated container, and returns artifacts.
This does not change the ranking above — it makes the analytical/display items cheaper to finish,
and it leaves the *proactive* half (action queue, briefing, weekly routines) exactly where it was.

The two external models worth borrowing from without live-coupling: **Grocy** for chore rotation
and **Monica** for the people-CRM shape. Keep Principle 1: sync a canonical copy into Postgres,
as the calendar and Notion integrations already do.

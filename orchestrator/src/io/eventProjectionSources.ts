/**
 * @file orchestrator/src/io/eventProjectionSources.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the event projection sources
 * @description
 * One read+write pass per v0 source into the projection. Each slice reads one source table for a
 * single user and maps only columns that actually exist. Calendar has no attendee email, so its
 * events keep subject_entity_id null. An optional source table absent on this deployment is
 * skipped via to_regclass rather than aborting the batch.
 *
 * The purchase source is `vision_images` — 0066's `purchases`, renamed by 0067 — and only rows
 * whose doc_type is receipt/invoice/subscription are purchases. Scene and document photos stay
 * out of the event spine; the durable image is not automatically a transaction. The legacy
 * `purchases` name is used only when `vision_images` is absent.
 *
 * This file used to hold all four projectors. It is now a façade over the two core sources left —
 * io/eventProjectionSources/{purchases,calendar}.ts, together with the prune helper each one owns —
 * plus the ordering rule itself, which moved to io/projectionSources.ts when the sources became a
 * registered seam. Two names have left since: `projectSeqtaContacts` (SEQTA's table is its package's)
 * and `projectEmail` (so is `email_classifications`).
 *
 * Ordering is fixed (email, purchases, calendar) so alias provenance and canonical names are
 * deterministic across runs. These functions never update or delete source rows. They do prune
 * their own derived events when a source row has gone (the ICS sync prunes stale occurrences,
 * emails can be deleted, an image can be removed): the spine mirrors today's sources rather than
 * accumulating rows no source explains.
 *
 * @api-declaration
 * projectPurchases(session, userId) — purchase events and merchant organisation entities
 * projectCalendar(session, userId) — calendar.event rows, deliberately with no subject
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export { projectCalendar } from './eventProjectionSources/calendar.js';
export { projectPurchases } from './eventProjectionSources/purchases.js';

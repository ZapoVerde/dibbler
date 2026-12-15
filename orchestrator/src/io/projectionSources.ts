/**
 * @file orchestrator/src/io/projectionSources.ts
 * @stamp 2026-11-11
 * @architectural-role Pure Function — composes the event spine's sources, core first
 * @description
 * The events + entities spine reads a handful of source tables and writes derived rows into
 * `events`, `entities` and `entity_aliases`. Until now the list of sources was a hard-coded
 * import chain: `eventProjection.ts` imported four projectors and called them in a fixed order.
 * That is fine while every source is core, and wrong the moment one belongs to an add-on — the
 * spine would keep reading a table whose package is disabled, and a purge of that package would
 * leave a core module pointing at a table that no longer exists.
 *
 * So a source is now a value: an id, the package that owns it (null for core), and the projector.
 * Core's three live here as `CORE_PROJECTION_SOURCES`; a package contributes its own through
 * `registerProjectionSources(deps)`, which the loader only calls for enabled packages. The order
 * is core sources in declaration order, then package sources in load order — the same shape
 * `composeRoutes` uses, and for the same reason: a package cannot reorder core.
 *
 * **Why order is behaviour here.** Alias provenance and canonical names depend on which source
 * resolves an email first: `resolveByAlias` creates the entity on the first hit, so an email
 * address seen by both the email classifier and SEQTA contacts belongs to whichever ran first.
 * Core-first keeps that stable across a package being enabled or disabled, and within core the
 * order is unchanged from the pre-registry file.
 *
 * **A source may be absent by design.** Two of core's three guard on `to_regclass` because Vision
 * images (and the legacy `purchases` table) may not exist on a deployment. A package's source gets
 * the same treatment from its own package: a disabled SEQTA registers nothing at all, which is
 * stronger than a guard — the code never runs.
 *
 * @api-declaration
 * ProjectionSource — { id, pluginId, run(session, userId) }
 * CORE_PROJECTION_SOURCES — purchases then calendar, in the order they have always run
 * composeProjectionSources(pluginSources, onDuplicate?) — core first, then package sources
 *
 * @contract
 *   assertions:
 *     purity:          pure (a list; the projectors it names are not)
 *     state_ownership: []
 *     external_io:     []
 */

import type { DbSession } from './postgres.js';
import type { ProjectionCounts } from './eventProjectionStore.js';
import { projectCalendar } from './eventProjectionSources/calendar.js';
import { projectPurchases } from './eventProjectionSources/purchases.js';

/** One source the spine can project. `pluginId` is null for a core table and the manifest id for a
 *  package's, which is what lets a report say whose source produced nothing. */
export interface ProjectionSource {
  id: string;
  pluginId: string | null;
  /** Reads its own source tables for this user and writes derived rows. Never updates or deletes a
   *  source row; a source that needs pruning of its own derived events does that here too. */
  run(session: DbSession, userId: string): Promise<ProjectionCounts>;
}

/**
 * Core's sources, in the order they have always run.
 *
 * `email` used to be first here. It moved into the Email package (which owns `email_classifications`),
 * so it is now a package source that runs after core's — and a deployment with Email disabled simply
 * does not project mail. That changes alias provenance in one visible way: with both SEQTA and Email
 * enabled, the School package's staff-email source now resolves an address before the classifier
 * does, so a teacher who appears in both is a `seqta_contacts` alias rather than an
 * `email_classifications` one. The person entity is the same either way — the alias is a lookup key,
 * not a label — which is why this reordering is safe rather than merely convenient.
 *
 * `purchases` then `calendar` keep their relative order: purchase provenance is deterministic only
 * because the sequence is fixed.
 */
export const CORE_PROJECTION_SOURCES: readonly ProjectionSource[] = [
  { id: 'purchases', pluginId: null, run: projectPurchases },
  { id: 'calendar', pluginId: null, run: projectCalendar },
];

/**
 * The full source list for this boot: core's, then whatever enabled packages registered.
 *
 * A duplicate id is dropped and reported through `onDuplicate` rather than thrown: the second
 * registration is always the one to drop, since core ran first and its order is the contract. A
 * package accidentally registering `email` twice would otherwise make the whole spine fail at
 * boot. Reported rather than silent because a package naming a core source is a package with a
 * bug in its `registerProjectionSources`, and a log line is the only place it can be seen.
 */
export function composeProjectionSources(
  pluginSources: readonly ProjectionSource[] = [],
  onDuplicate?: (source: ProjectionSource) => void,
): ProjectionSource[] {
  const seen = new Set(CORE_PROJECTION_SOURCES.map((source) => source.id));
  const extra: ProjectionSource[] = [];
  for (const source of pluginSources) {
    if (seen.has(source.id)) {
      onDuplicate?.(source);
      continue;
    }
    seen.add(source.id);
    extra.push(source);
  }
  return [...CORE_PROJECTION_SOURCES, ...extra];
}

/**
 * @file orchestrator/src/io/eventProjectionSources/purchases.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — receipt-shaped vision images into the projection
 * @description
 * projectPurchases and its prune helper, split out of io/eventProjectionSources.ts. The purchase
 * source is `vision_images` — 0066's `purchases`, renamed by 0067 — and only rows whose doc_type
 * is receipt/invoice/subscription are purchases. Scene and document photos stay out of the event
 * spine; the durable image is not automatically a transaction. The legacy `purchases` name is used
 * only when `vision_images` is absent. Each row resolves its merchant as an exact organisation
 * alias and upserts a purchase event; a removed image means the event is pruned. This function
 * never updates or deletes source rows.
 *
 * @api-declaration
 * projectPurchases(session, userId) — purchase events and merchant organisation entities
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads from sources, writes projection tables)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession } from '../postgres.js';
import {
  canonicalMerchantName,
  normalizeMerchantName,
} from '../../util/entityIdentity.js';
import {
  boundPayloadText,
  resolveByAlias,
  tableExists,
  upsertEvent,
  ZERO_COUNTS,
  type ProjectionCounts,
} from '../eventProjectionStore.js';

interface PurchaseSourceRow {
  purchase_id: string;
  merchant: string | null;
  merchant_category: string | null;
  purchased_at: string | null;
  created_at: string;
  currency: string | null;
  printed_total: string | number | null;
  computed_sum: string | number | null;
  doc_type: string;
}

export async function projectPurchases(session: DbSession, userId: string): Promise<ProjectionCounts> {
  // 0067_vision_rename.sql renamed 0066's purchases table to vision_images: the durable row is the
  // image, and a purchase is the receipt-shaped subset of that feed. The old name is still checked
  // as a fallback for a deployment that applied 0066 but not 0067. doc_type is the financial
  // signal, so scene/document images never become purchase events; this is still only the columns
  // that exist, with no inferred merchant.
  const hasVisionImages = await tableExists(session, 'public.vision_images');
  const hasLegacyPurchases = !hasVisionImages && (await tableExists(session, 'public.purchases'));
  if (!hasVisionImages && !hasLegacyPurchases) {
    // The source is gone (or was never present). Any event still pointing at it is stale; the
    // projection mirrors sources, it does not keep a private history of its own.
    await pruneStalePurchaseEvents(session, userId, undefined);
    return { ...ZERO_COUNTS };
  }

  const rows = hasVisionImages
    ? await session.query<PurchaseSourceRow>(
        `select image_id as purchase_id, merchant, merchant_category, purchased_at, created_at,
                currency, printed_total, computed_sum, doc_type
           from vision_images
          where user_id = $1
            and doc_type in ('receipt', 'invoice', 'subscription')
          order by coalesce(purchased_at, created_at), image_id`,
        [userId],
      )
    : await session.query<PurchaseSourceRow>(
        `select purchase_id, merchant, merchant_category, purchased_at, created_at, currency,
                printed_total, computed_sum, doc_type
           from purchases
          where user_id = $1
            and doc_type in ('receipt', 'invoice', 'subscription')
          order by coalesce(purchased_at, created_at), purchase_id`,
        [userId],
      );
  const counts = { ...ZERO_COUNTS };
  for (const row of rows) {
    const merchantLabel = canonicalMerchantName(row.merchant);
    const aliasValue = normalizeMerchantName(merchantLabel)!;
    const resolved = await resolveByAlias(session, userId, {
      kind: 'organisation',
      canonicalName: merchantLabel,
      aliasKind: 'merchant_name',
      aliasValue,
      source: 'purchases',
      sourceId: row.purchase_id,
    });
    await upsertEvent(session, userId, {
      kind: 'purchase',
      occurredAt: row.purchased_at ?? row.created_at,
      subjectEntityId: resolved.entityId,
      source: 'purchases',
      sourceId: row.purchase_id,
      title: row.merchant?.trim() || row.doc_type,
      payload: {
        merchant: boundPayloadText(row.merchant, 500),
        currency: boundPayloadText(row.currency, 10),
        printed_total: row.printed_total,
        computed_sum: row.computed_sum,
        merchant_category: boundPayloadText(row.merchant_category, 100),
      },
    });
    counts.entities += 1;
    counts.aliases += 1;
    counts.events += 1;
  }
  await pruneStalePurchaseEvents(session, userId, hasVisionImages ? 'vision_images' : 'purchases');
  return counts;
}

type PurchaseSourceTable = 'vision_images' | 'purchases' | undefined;

/**
 * Remove projected purchase events whose source row no longer exists. The projection is a mirror,
 * not an append-only log: a vision image can be removed. Without this pass those events stay
 * visible forever, which the live verify-entities check catches as `events > source rows`.
 *
 * The helper uses NOT EXISTS against the source table inside the caller's user-scoped
 * transaction, so it sees exactly the rows the projector just read and is a no-op when nothing
 * is stale. It runs after the upsert loop; a just-written event always has a matching source row.
 * When no source table exists at all, every projected purchase event is stale by definition.
 */
async function pruneStalePurchaseEvents(
  session: DbSession,
  userId: string,
  sourceTable: PurchaseSourceTable,
): Promise<void> {
  if (sourceTable === 'vision_images') {
    await session.query(
      `delete from events ev
        where ev.user_id = $1
          and ev.source = 'purchases'
          and not exists (
            select 1
              from vision_images v
             where v.user_id = ev.user_id
               and v.image_id::text = ev.source_id
          )`,
      [userId],
    );
    return;
  }
  if (sourceTable === 'purchases') {
    await session.query(
      `delete from events ev
        where ev.user_id = $1
          and ev.source = 'purchases'
          and not exists (
            select 1
              from purchases p
             where p.user_id = ev.user_id
               and p.purchase_id::text = ev.source_id
          )`,
      [userId],
    );
    return;
  }
  await session.query(
    `delete from events
      where user_id = $1 and source = 'purchases'`,
    [userId],
  );
}

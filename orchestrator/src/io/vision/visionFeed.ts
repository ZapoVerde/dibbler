/**
 * @file orchestrator/src/io/vision/visionFeed.ts
 * @stamp 2026-11-19
 * @architectural-role IO Wrapper — the Vision page's read surface
 * @description
 * Two reads the page needs and nothing more: a paged list of images for the feed, and the stored
 * line items for one image. Both are user-scoped through withUserScope, so the same RLS policy that
 * protects the rows protects the listing — there is no admin path that bypasses it.
 *
 * The listing returns summary fields only (type, status, merchant, total, cost) and not `raw_json`
 * or the full line table: a grid that fetched 79 line rows per image would be slow for the sake of
 * data nobody is looking at yet. Lines are a second call, on selection.
 *
 * Totals are computed over the whole filter rather than the returned page. A page that reported its
 * own sum would start lying the moment the feed outgrew one screen.
 *
 * MAX_LIMIT is exported so the route refuses a nonsensical ?limit= with a 400 while both agree on
 * the same ceiling; the clamp below stays as a second line of defence for any other caller.
 *
 * @api-declaration
 * listVisionImages(db, userId, query), getVisionLines(db, userId, imageId),
 * getVisionLinesInSession(session, imageId) — the same read for a caller that already holds a
 * scoped transaction (a tool handler); MAX_LIMIT — the feed's page ceiling
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession, PostgresClient } from '../postgres.js';

export type VisionImageType = 'receipt' | 'document' | 'scene';
export type VisionBalanceStatus = 'ok' | 'flagged' | 'unverified';

export interface VisionImageSummary {
  imageId: string;
  imageType: VisionImageType | null;
  primaryContent: string | null;
  description: string | null;
  descriptionDetailed: string | null;
  merchant: string | null;
  merchantCategory: string | null;
  purchasedAt: string | null;
  currency: string;
  printedTotal: number | null;
  computedSum: number | null;
  difference: number | null;
  balanceStatus: VisionBalanceStatus;
  costUsd: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  modelId: string | null;
  imagePath: string | null;
  sourceRef: string | null;
  createdAt: string;
}

export interface VisionLine {
  lineNo: number;
  code: string | null;
  lineText: string | null;
  description: string | null;
  packQty: number;
  sizeValue: number | null;
  sizeUnit: string;
  quantity: number;
  amount: number | null;
  taxCode: string | null;
  tags: string[];
  unitCost: number | null;
  unitBasis: string;
}

export interface VisionListQuery {
  imageType?: VisionImageType;
  balanceStatus?: VisionBalanceStatus;
  limit?: number;
  /** Keyset pagination: pass the createdAt of the oldest row already shown. */
  before?: string;
}

const DEFAULT_LIMIT = 50;
/** Exported so the route can refuse a nonsensical ?limit= with a 400 instead of silently clamping
 *  it, while both still agree on the ceiling. */
export const MAX_LIMIT = 200;

/** numeric arrives as a string from pg; null must stay null rather than becoming 0. */
function num(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

const SUMMARY_COLUMNS = `image_id, image_type, primary_content, description, description_detailed,
              merchant, merchant_category, purchased_at, currency,
              printed_total, computed_sum, difference, balance_status,
              cost_usd, prompt_tokens, completion_tokens, model_id, image_path, source_ref, created_at`;

function toSummary(row: Record<string, unknown>): VisionImageSummary {
  return {
    imageId: String(row.image_id),
    imageType: (row.image_type as VisionImageType | null) ?? null,
    primaryContent: (row.primary_content as string | null) ?? null,
    description: (row.description as string | null) ?? null,
    descriptionDetailed: (row.description_detailed as string | null) ?? null,
    merchant: (row.merchant as string | null) ?? null,
    merchantCategory: (row.merchant_category as string | null) ?? null,
    purchasedAt: row.purchased_at ? new Date(row.purchased_at as string).toISOString() : null,
    currency: String(row.currency ?? 'AUD'),
    printedTotal: num(row.printed_total),
    computedSum: num(row.computed_sum),
    difference: num(row.difference),
    balanceStatus: row.balance_status as VisionBalanceStatus,
    costUsd: num(row.cost_usd),
    promptTokens: num(row.prompt_tokens),
    completionTokens: num(row.completion_tokens),
    modelId: (row.model_id as string | null) ?? null,
    imagePath: (row.image_path as string | null) ?? null,
    sourceRef: (row.source_ref as string | null) ?? null,
    createdAt: new Date(row.created_at as string).toISOString(),
  };
}

/** Shared filter builder so the page query and the totals query can never disagree about scope. */
function buildFilters(userId: string, query: VisionListQuery): { clause: string; params: unknown[] } {
  const filters: string[] = ['user_id = $1'];
  const params: unknown[] = [userId];
  if (query.imageType) {
    params.push(query.imageType);
    filters.push(`image_type = $${params.length}`);
  }
  if (query.balanceStatus) {
    params.push(query.balanceStatus);
    filters.push(`balance_status = $${params.length}`);
  }
  if (query.before) {
    params.push(query.before);
    filters.push(`created_at < $${params.length}`);
  }
  return { clause: filters.join(' and '), params };
}

export async function listVisionImages(
  db: PostgresClient,
  userId: string,
  query: VisionListQuery = {},
): Promise<{ images: VisionImageSummary[]; totals: { count: number; costUsd: number | null } }> {
  const limit = Math.min(Math.max(query.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const { clause, params } = buildFilters(userId, query);

  return db.withUserScope(userId, async (session) => {
    const rows = await session.query<Record<string, unknown>>(
      `select ${SUMMARY_COLUMNS}
         from vision_images
        where ${clause}
        order by created_at desc
        limit $${params.length + 1}`,
      [...params, limit],
    );

    const totals = await session.query<{ count: string; cost: string | null }>(
      `select count(*)::text as count, sum(cost_usd)::text as cost
         from vision_images
        where ${clause}`,
      params,
    );

    return {
      images: rows.map(toSummary),
      totals: { count: Number(totals[0]?.count ?? 0), costUsd: num(totals[0]?.cost ?? null) },
    };
  });
}

export async function getVisionLines(db: PostgresClient, userId: string, imageId: string): Promise<VisionLine[]> {
  return db.withUserScope(userId, (session) => getVisionLinesInSession(session, imageId));
}

/** The same read against a session the caller already holds — a tool handler's turn transaction
 *  (orchestrator/loop.ts) is already user-scoped, and opening a second scope there would put the
 *  read on a different connection from the write that produced the rows.
 *
 *  No user_id predicate here on purpose: the caller's session carries the RLS scope, and
 *  `vision_image_costs` is a plain view over two FORCE-RLS tables, so an out-of-scope call returns
 *  nothing rather than someone else's lines. */
export async function getVisionLinesInSession(session: DbSession, imageId: string): Promise<VisionLine[]> {
  const rows = await session.query<Record<string, unknown>>(
    `select line_no, code, line_text, description, pack_qty, size_value, size_unit,
            quantity, amount, tax_code, tags, unit_cost, unit_basis
       from vision_image_costs
      where image_id = $1
      order by line_no`,
    [imageId],
  );
  return rows.map((row) => ({
    lineNo: Number(row.line_no),
    code: (row.code as string | null) ?? null,
    lineText: (row.line_text as string | null) ?? null,
    description: (row.description as string | null) ?? null,
    packQty: Number(row.pack_qty),
    sizeValue: num(row.size_value),
    sizeUnit: String(row.size_unit),
    quantity: Number(row.quantity),
    amount: num(row.amount),
    taxCode: (row.tax_code as string | null) ?? null,
    tags: (row.tags as string[] | null) ?? [],
    unitCost: num(row.unit_cost),
    unitBasis: String(row.unit_basis),
  }));
}

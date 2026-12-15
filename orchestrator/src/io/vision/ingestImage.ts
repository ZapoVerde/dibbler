/**
 * @file orchestrator/src/io/vision/ingestImage.ts
 * @stamp 2026-10-30
 * @architectural-role IO Wrapper — read, reconcile, persist
 * @description
 * The whole pipeline for one image, in the order the invariants require:
 *
 *   readImage (model)  ->  reconcile (pure)  ->  persist (Postgres)
 *
 * reconcile runs between the two on purpose. The balance status is written by this function from
 * its own arithmetic, never taken from the model, and never adjusted afterwards to make a row look
 * clean. A flagged receipt is stored flagged; that row is the work item for offline tuning.
 *
 * Every image is stored, whatever it turns out to be: a receipt carries line items and a balance
 * status, anything else carries its description and nothing else. The receipt fields are nullable
 * because a photo of a birthday box is a first-class row in the feed, not a failed receipt.
 *
 * Idempotency has two layers, because both failure modes are real:
 *   - image_sha256 unique per user: re-uploading the same photo doesn't create a second row
 *     (this session ingested one receipt four times during development — $1198 of phantom groceries)
 *   - vision_image_lines unique (image_id, line_no): re-running the same image replaces its
 *     lines rather than appending a second copy of all 79
 *
 * @api-declaration
 * ingestImage(deps, args) — returns the stored image with its classification and, for a receipt,
 *   its computed balance status
 *
 * @contract
 *   assertions:
 *     purity:          impure (LLM + Postgres)
 *     state_ownership: []
 *     external_io:     [LLM, Postgres]
 */

import { createHash } from 'node:crypto';
import type { DbSession } from '../postgres.js';
import type { LlmImageAttachment } from '../llm/types.js';
import type { ImageReading } from './readImage.js';
import type { LlmUsage } from '../llm/types.js';
import { reconcile, type BalanceStatus } from './reconcile.js';
import { parseReceiptDate } from './parseReceiptDate.js';

export interface IngestionDeps {
  /** Reads the image. Kept as the narrowest possible shape so a caller can supply the plain
   *  readImage-bound provider or a fallback-wrapping reader (visionProvider.ts) without this
   *  module knowing about provider selection. */
  reader: { read(image: LlmImageAttachment): Promise<{ reading: ImageReading; usage?: LlmUsage; modelName: string; provider?: string; fellBack?: boolean }> };
  session: DbSession;
  userId: string;
  /** Operator-editable prompt (vision_prompt). Defaults to the built-in transcribe-only
   *  instructions when absent, so a caller that hasn't been updated still behaves correctly. */
  systemPrompt?: string;
  /** Image bytes are written here when supplied, so the feed can show a thumbnail. */
  storeImage?: (sha256: string, mimeType: string, base64: string) => Promise<string>;
  signal?: AbortSignal;
  /** IANA zone the receipt's printed wall-clock time is in — normally
   *  orchestrator_settings.workspace_timezone. Required rather than defaulted: silently assuming
   *  UTC is how every non-UTC receipt ends up hours off. */
  timeZone: string;
}

export interface IngestArgs {
  image: LlmImageAttachment;
  /** Defaults to the image's own SHA-256. Callers that already have a stable reference (a file
   *  path, an email attachment id) can pass their own. */
  sourceRef?: string;
  /** Overrides the model's guess when present (e.g. a known statement period). */
  purchasedAt?: string;
}

export interface IngestResult {
  imageId: string;
  deduped: boolean;
  status: BalanceStatus;
  computedSum: number;
  difference: number | null;
  lineCount: number;
  /** Which connection actually read it, and whether the primary failed first. */
  provider?: string;
  fellBack?: boolean;
  /** Null on a dedupe hit: the image was already read, so re-reading it would burn an extra vision
   *  call to produce a result we would then throw away. */
  reading: ImageReading | null;
}

function toMoney(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100) / 100;
}

export async function ingestImage(deps: IngestionDeps, args: IngestArgs): Promise<IngestResult> {
  const { session, userId, timeZone } = deps;
  const imageSha256 = createHash('sha256').update(args.image.base64, 'base64').digest('hex');

  const existing = await session.query<{ image_id: string }>(
    'select image_id from vision_images where user_id = $1 and image_sha256 = $2',
    [userId, imageSha256],
  );
  if (existing.length > 0) {
    const reRead = await session.query<{ image_id: string; balance_status: BalanceStatus; computed_sum: string; difference: string | null }>(
      'select image_id, balance_status, computed_sum, difference from vision_images where image_id = $1',
      [existing[0].image_id],
    );
    const row = reRead[0];
    return {
      imageId: row.image_id,
      deduped: true,
      status: row.balance_status,
      computedSum: Number(row.computed_sum),
      difference: row.difference === null ? null : Number(row.difference),
      lineCount: 0,
      reading: null,
    };
  }

  const { reading, usage, modelName, provider, fellBack } = await deps.reader.read(args.image);
  const receipt = reading.receipt;
  const lines = receipt?.line_items ?? [];
  const printedTotal = receipt?.printed_total ?? null;
  const balance = reconcile(lines, printedTotal);

  const docType =
    reading.image_type === 'receipt'
      ? receipt?.category === 'streaming' || receipt?.category === 'software' || receipt?.category === 'insurance'
        ? 'subscription'
        : receipt?.category === 'parking' || receipt?.category === 'fuel'
          ? 'invoice'
          : 'receipt'
      : 'other';

  // Persisted per image so cost can be reported truthfully (from the provider's own figure, not an
  // estimate) and so a later prompt/model change doesn't retroactively misattribute old readings.
  const promptChars = (deps.systemPrompt ?? '').length || null;
  const storedPath = deps.storeImage
    ? await deps.storeImage(imageSha256, args.image.mimeType, args.image.base64)
    : null;

  const uncertain = [...(receipt?.uncertain_fields ?? [])];
  const purchasedAt = parseReceiptDate(args.purchasedAt ?? receipt?.date_time ?? null, timeZone);
  if (!purchasedAt && receipt?.date_time) uncertain.push('receipt.date_time');

  const inserted = await session.query<{ image_id: string }>(
    `insert into vision_images
       (user_id, image_sha256, source_ref, image_type, primary_content, description,
        description_detailed, transcription,
        doc_type, merchant, merchant_category, purchased_at,
        currency, printed_subtotal, printed_total, computed_sum, balance_status, tax_summary,
        uncertain_fields, raw_json,
        prompt_tokens, completion_tokens, reasoning_tokens, cost_usd, image_path, model_id, prompt_chars)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
             $21,$22,$23,$24,$25,$26,$27)
     returning image_id`,
    [
      userId,
      imageSha256,
      args.sourceRef ?? null,
      reading.image_type,
      reading.primary_content,
      reading.description,
      reading.description_detailed,
      reading.transcription,
      docType,
      receipt?.merchant ?? null,
      receipt?.category ?? null,
      purchasedAt,
      'AUD',
      toMoney(receipt?.printed_subtotal ?? null),
      toMoney(printedTotal),
      toMoney(balance.computedSum),
      balance.status,
      receipt?.tax_summary ?? null,
      uncertain,
      JSON.stringify(reading),
      usage?.promptTokens ?? null,
      usage?.completionTokens ?? null,
      usage?.reasoningTokens ?? null,
      usage?.costUsd ?? null,
      storedPath,
      // provider is already "<profile>:<model>" (the visionModels id). modelName here is the
      // adapter's display name ("openai-compatible"), which is not a model and made every row read
      // "opencode-go:gemini-4-argon:openai-compatible".
      provider ?? modelName,
      promptChars,
    ],
  );
  const imageId = inserted[0].image_id;

  for (const [index, line] of lines.entries()) {
    await session.query(
      `insert into vision_image_lines
         (image_id, user_id, line_no, code, line_text, description,
          pack_qty, size_value, size_unit, amount, tax_code)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       on conflict (image_id, line_no) do update set
         code = excluded.code,
         line_text = excluded.line_text,
         description = excluded.description,
         pack_qty = excluded.pack_qty,
         size_value = excluded.size_value,
         size_unit = excluded.size_unit,
         amount = excluded.amount,
         tax_code = excluded.tax_code`,
      [
        imageId,
        userId,
        index + 1,
        line.code,
        line.line_text,
        line.description,
        line.pack_qty,
        line.size_value,
        line.size_unit,
        toMoney(line.amount),
        line.tax_code,
      ],
    );
  }

  return {
    imageId,
    provider,
    fellBack,
    deduped: false,
    status: balance.status,
    computedSum: balance.computedSum,
    difference: balance.difference,
    lineCount: lines.length,
    reading,
  };
}

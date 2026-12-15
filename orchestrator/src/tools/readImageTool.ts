/**
 * @file orchestrator/src/tools/readImageTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — the read_image tool
 * @description
 * The on-demand half of the chat image path. A chat model sees an attached image natively while it
 * is in the replay window (io/chatImages.ts); this tool exists for the images where looking is not
 * enough — a receipt, whose line items must be transcribed and whose arithmetic must be the
 * harness's, not the model's (docs/spec.md §6.11).
 *
 * The pipeline is the Vision page's, unchanged: readImage (model) -> reconcile (pure) -> persist.
 * The point of sharing it rather than re-implementing a "read this image" prompt here is that a
 * receipt read from chat and one uploaded to the Vision page produce byte-identical ledger rows,
 * the same balance status, and the same dedupe. Nothing about this tool is allowed to become a
 * second, subtly different reader.
 *
 * Deliberately NOT gated on the chat connection's own vision capability: the reader is built from
 * the active/selected vision_connections row (llmForVisionModel), so a receipt works on a text-only
 * chat model and on a chat connection that was never chosen as a reader. That is the whole reason
 * the tool exists rather than only relying on native replay.
 *
 * The result is text (tool results are text, and every adapter agrees on that); the bytes never
 * travel back. What comes back is the reconciled summary plus the line table, which is what a
 * conversation about "what did this meal cost" actually needs.
 *
 * Idempotency is ingestImage's: re-reading an image already read returns deduped:true with the
 * stored answer and no second model call. The chat image row records which ledger row it produced
 * (linkChatImageToVision) so "already read" is visible without re-running anything.
 *
 * @api-declaration createReadImageTool(deps) -> RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, filesystem, LLM via the injected reader factory)
 *     state_ownership: []
 *     external_io:     [Postgres, filesystem, LLM]
 */

import { log } from '../io/logger.js';
import type { DbSession, PostgresClient } from '../io/postgres.js';
import { DEFAULT_HOUSEHOLD_TIMEZONE } from '../io/orchestratorSettings.js';
import type { OrchestratorSettingsStore } from '../io/orchestratorSettings.js';
import type { LlmImageAttachment, LlmProvider } from '../io/llm/types.js';
import type { ImageStore } from '../io/vision/imageStore.js';
import type { RegisteredTool } from '../orchestrator/toolRegistry.js';
import { getVisionConfig, type VisionModelOption } from '../io/vision/visionConfig.js';
import { createVisionReader } from '../io/vision/visionProvider.js';
import { ingestImage } from '../io/vision/ingestImage.js';
import { getVisionLinesInSession, type VisionLine } from '../io/vision/visionFeed.js';
import { linkChatImageToVision, readChatImageBytesInSession } from '../io/chatImages.js';
export interface ReadImageDeps {
  db: PostgresClient;
  settings: OrchestratorSettingsStore;
  /** Chat attachment bytes live here (io/chatImages.ts). */
  chatStore: ImageStore;
  /** The Vision ledger's own store — where ingestImage keeps the source image for the feed's
   *  thumbnail. Deliberately separate from chatStore: the two have different lifetimes and only
   *  one of them is swept at 30 days. */
  visionStore: ImageStore;
  /** Named connections, for the same model-picker validation the Vision page gets. */
  visionModels: () => Promise<VisionModelOption[]>;
  /** Builds a gated provider for a "<connection-id>:<model>" pair — index.ts's own resolver, so a
   *  call through this tool lands in llm_calls exactly like the Vision page's does. */
  llmForVisionModel: (modelId: string) => Promise<LlmProvider>;
}

/** One line of the ledger, as the model should see it: printed text plus the derived quantity and
 *  unit cost, with nulls omitted rather than rendered as "null" (a model reading "null" in a
 *  price column will sometimes invent a number for it). */
function lineSummary(line: VisionLine) {
  return {
    lineNo: line.lineNo,
    text: line.lineText ?? line.description ?? '',
    quantity: line.quantity,
    amount: line.amount,
    unitCost: line.unitCost,
    unitBasis: line.unitBasis,
    size: line.sizeValue === null ? null : `${line.sizeValue}${line.sizeUnit}`,
    packQty: line.packQty,
  };
}

export function createReadImageTool(deps: ReadImageDeps): RegisteredTool {
  return {
    definition: {
      name: 'read_image',
      description:
        'Transcribe an image the user attached in this chat (usually a receipt) through the Vision '
        + 'pipeline: every printed line, merchant, date, and printed total. The harness computes the '
        + 'line sum and the balance status itself, so the arithmetic in the result is authoritative '
        + '— unlike your own estimate from looking at the image. Use this when the conversation needs '
        + 'the numbers (cost per item, a meal total, whether a receipt balances), not for screenshots '
        + 'or photos you can simply describe. Re-reading an image already read is free and returns '
        + 'the stored answer. Omit imageId to use the most recent image in this chat.',
      parameters: {
        type: 'object',
        properties: {
          imageId: {
            type: 'string',
            description:
              'Id of the attachment to read, from the image list the turn provides. Omit for the '
              + 'most recent image in the conversation.',
          },
        },
      },
    },
    async handler(args, ctx) {
      const body = (typeof args === 'object' && args !== null ? args : {}) as Record<string, unknown>;
      const requestedId = typeof body.imageId === 'string' && body.imageId.trim() ? body.imageId.trim() : undefined;
      // A tool handler's session is the turn's own user-scoped transaction (loop.ts), but resolving
      // the attachment needs a plain client read of its own — using ctx.db keeps it in that same
      // transaction, which is what makes "read then link" atomic.
      const target = await resolveChatImage(deps, requestedId, ctx.db);
      if (!target) {
        return {
          error: requestedId
            ? `no image with id ${requestedId} is attached to this conversation, or it has expired (images are kept for 30 days)`
            : 'no image is attached to this conversation — ask the user to attach one',
        };
      }

      const config = await getVisionConfig({ settings: deps.settings, models: await deps.visionModels(), imageDir: '' });
      if (!config.modelId) {
        return { error: 'no vision connection is configured — add one in Settings → Connections → Vision, or set one on the Vision page' };
      }
      const fallbackLlm = config.fallbackModelId ? await deps.llmForVisionModel(config.fallbackModelId) : undefined;
      const reader = createVisionReader({
        primary: { id: config.modelId, llm: await deps.llmForVisionModel(config.modelId) },
        ...(config.fallbackModelId && fallbackLlm ? { fallback: { id: config.fallbackModelId, llm: fallbackLlm } } : {}),
        systemPrompt: config.prompt,
      });

      const image: LlmImageAttachment = { mimeType: target.mimeType, base64: target.base64 };
      try {
        // Attribution is the turn's own context: runTurn already wrapped this whole handler in
        // runWithCallContext (loop.ts), so the vision call inherits the chat's task_id and lands in
        // llm_calls beside the conversation that caused it. No context is opened here on purpose —
        // a second one would split one turn's spend across two task ids.
        const ingestion = await ingestImage(
          {
            reader,
            session: ctx.db,
            userId: ctx.userId,
            systemPrompt: config.prompt,
            timeZone: (await deps.settings.get('workspace_timezone')) ?? DEFAULT_HOUSEHOLD_TIMEZONE,
            storeImage: (sha, mime, payload) => deps.visionStore.save(sha, mime, payload),
          },
          { image, sourceRef: `chat-image:${target.imageId}` },
        );
        if (target.chatImageId) {
          await linkChatImageToVision(ctx.db, target.chatImageId, ingestion.imageId);
        }
        const lines = await getVisionLinesInSession(ctx.db, ingestion.imageId);
        const reading = ingestion.reading;

        return {
          imageId: target.imageId,
          visionImageId: ingestion.imageId,
          alreadyRead: ingestion.deduped,
          type: reading?.image_type ?? null,
          description: reading?.description ?? null,
          transcription: reading?.transcription ?? null,
          merchant: reading?.receipt?.merchant ?? null,
          dateTime: reading?.receipt?.date_time ?? null,
          category: reading?.receipt?.category ?? null,
          printedTotal: reading?.receipt?.printed_total ?? null,
          // The harness's own arithmetic (reconcile.ts), never the model's — this is the fact the
          // whole pipeline exists to produce.
          computedSum: ingestion.computedSum,
          difference: ingestion.difference,
          balanceStatus: ingestion.status,
          uncertainFields: reading?.receipt?.uncertain_fields ?? [],
          lines: lines.map(lineSummary),
          readBy: ingestion.provider ?? null,
          fellBack: ingestion.fellBack ?? false,
          costUsd: null,
        };
      } catch (err) {
        // A provider failure is worth reporting as a tool error rather than a turn failure: the
        // conversation can continue, and the model can tell the user what went wrong.
        log.error('read_image failed', err);
        return { error: `the vision reader failed: ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  };
}

interface ResolvedChatImage {
  /** chat_message_images.image_id, or null when the bytes came from somewhere without a row. */
  chatImageId: string | null;
  imageId: string;
  mimeType: string;
  base64: string;
}

/** Finds the attachment to read: the named one, or the most recent in this conversation. A named
 *  id that does not resolve is a hard miss (the caller asked for something specific); the default
 *  path simply finds nothing when the chat never carried an image.
 *
 *  `session` is the tool handler's own user-scoped transaction, so the lookup, the byte read and
 *  the vision linkage all land in one place. */
async function resolveChatImage(
  deps: ReadImageDeps,
  requestedId: string | undefined,
  session: DbSession,
): Promise<ResolvedChatImage | null> {
  const rows = requestedId
    ? await session.query<{ image_id: string }>(
        'select image_id from chat_message_images where image_id = $1 and expires_at > now()',
        [requestedId],
      )
    : await session.query<{ image_id: string }>(
        `select i.image_id
           from chat_message_images i
          where i.expires_at > now()
          order by i.created_at desc
          limit 1`,
      );
  const row = rows[0];
  if (!row) return null;

  const bytes = await readChatImageBytesInSession(session, row.image_id, deps.chatStore);
  if (!bytes) return null;
  return {
    chatImageId: row.image_id,
    imageId: row.image_id,
    mimeType: bytes.mimeType,
    base64: bytes.base64,
  };
}

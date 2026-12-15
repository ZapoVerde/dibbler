/**
 * @file orchestrator/src/io/vision/readImage.ts
 * @stamp 2026-10-30
 * @architectural-role IO Wrapper — forced-schema vision call
 * @description
 * One image in, one structured reading out. Mirrors classifyNote.ts's forced-tool pattern
 * (docs/spec.md §6.1) rather than asking for JSON in prose: a vision model asked to "return JSON"
 * will sometimes wrap it in a fence, prepend an apology, or emit two objects, and none of that
 * needs to be a parse error at the IO boundary. forceTool narrows what the model is offered; the
 * runtime check below still validates the shape, because narrowing isn't a guarantee.
 *
 * The single most important property of this prompt is what it does NOT ask for: no sums, no
 * differences, no balance judgement, no unit prices. A model asked to verify its own arithmetic
 * reports the expected answer rather than the computed one — measured on this very receipt, where
 * it claimed difference 0.00 while its own line items summed 2.71 short. Transcription is the
 * model's job; arithmetic is the caller's (reconcilePurchase in ./reconcile.ts).
 *
 * @api-declaration
 * readImage(llm, image) — throws if the model doesn't call read_receipt or calls it with a
 *   malformed payload, rather than returning a partially-guessed reading
 *
 * @contract
 *   assertions:
 *     purity:          impure (calls the LLM)
 *     state_ownership: []
 *     external_io:     [LLM, via the LlmProvider passed in]
 */

import type { LlmImageAttachment, LlmProvider, LlmUsage, ToolDefinition } from '../llm/types.js';

export type DocumentKind = 'receipt' | 'document' | 'scene';
export type MerchantCategory =
  | 'grocery' | 'restaurant' | 'cafe' | 'fuel' | 'parking' | 'retail'
  | 'services' | 'insurance' | 'streaming' | 'software' | 'utilities' | 'other';

export interface ReadLineItem {
  code: string | null;
  line_text: string;
  description: string | null;
  pack_qty: number;
  size_value: number | null;
  size_unit: 'g' | 'ml' | 'each';
  amount: number | null;
  tax_code: string | null;
}

export interface ImageReading {
  image_type: DocumentKind;
  primary_content: 'text' | 'mixed' | 'non-text';
  description: string;
  /** Only for images whose primary subject is not text (non-text or mixed). Null for receipts and
   *  text documents, where the lines or transcription are the payload and prose adds hallucination
   *  risk rather than information. */
  description_detailed: string | null;
  transcription: string | null;
  receipt: {
    merchant: string | null;
    date_time: string | null;
    category: MerchantCategory | null;
    line_items: ReadLineItem[];
    printed_subtotal: number | null;
    printed_total: number | null;
    tax_summary: string | null;
    uncertain_fields: string[];
  } | null;
}

/** Generous on purpose — see the note in readImage. 16384 matches the default the OpenAI-compatible
 *  adapter already uses for tool-call payloads. */
const DEFAULT_MAX_TOKENS = 16_384;

const CATEGORIES: MerchantCategory[] = [
  'grocery', 'restaurant', 'cafe', 'fuel', 'parking', 'retail',
  'services', 'insurance', 'streaming', 'software', 'utilities', 'other',
];

const readReceiptTool: ToolDefinition = {
  name: 'read_receipt',
  description:
    'Interpret one image: classify it, describe it, and if it is a receipt transcribe every ' +
    'purchased line with its printed amount.',
  parameters: {
    type: 'object',
    properties: {
      image_type: {
        type: 'string',
        enum: ['receipt', 'document', 'scene'],
        description:
          'receipt = purchase receipt, tax invoice, docket, EFTPOS slip, parking or toll ticket. ' +
          'document = text is the main subject but is not a receipt. ' +
          'scene = the main subject is not text.',
      },
      primary_content: {
        type: 'string',
        enum: ['text', 'mixed', 'non-text'],
        description: 'Whether the primary subject of the image is textual.',
      },
      description: {
        type: 'string',
        description: 'One sentence naming the main subject, for a feed listing.',
      },
      description_detailed: {
        type: ['string', 'null'],
        description:
          'Only when primary_content is "non-text" or "mixed". Three to six sentences: the main ' +
          'subject, the setting, notable objects, what is happening, and how the frame is ' +
          'arranged. Quote any visible text verbatim. Null for receipts and text documents.',
      },
      transcription: {
        type: ['string', 'null'],
        description: 'For image_type=document only: the full visible text, verbatim. Otherwise null.',
      },
      receipt: {
        type: ['object', 'null'],
        description: 'For image_type=receipt only. Otherwise null.',
        properties: {
          merchant: { type: ['string', 'null'], description: 'Business name as printed.' },
          date_time: { type: ['string', 'null'], description: 'Transaction date/time as printed.' },
          category: { type: ['string', 'null'], enum: [...CATEGORIES, null] },
          line_items: {
            type: 'array',
            description:
              'Purchased lines only. Never subtotal, total, tax, EFTPOS, payment or footer lines.',
            items: {
              type: 'object',
              properties: {
                code: {
                  type: ['string', 'null'],
                  description: 'The product/item number printed on the line, as text. Null if none.',
                },
                line_text: { type: 'string', description: 'The line exactly as printed, verbatim.' },
                description: {
                  type: ['string', 'null'],
                  description:
                    'Short plain English expanding the shop abbreviation. ' +
                    'e.g. "YogVllaVanKids140g" -> "kids vanilla yoghurt pouch, 140g".',
                },
                pack_qty: {
                  type: 'number',
                  description:
                    'How many discrete units this line covers, from a printed multiplier: ' +
                    '"4PK" -> 4, "4x220g" -> 4, single item -> 1.',
                },
                size_value: {
                  type: ['number', 'null'],
                  description:
                    'The size of ONE unit, from printed text: "4x220g" -> 220, "500g" -> 500, ' +
                    '"1L" -> 1000 (ml). Null when no size is printed.',
                },
                size_unit: { type: 'string', enum: ['g', 'ml', 'each'] },
                amount: {
                  type: ['number', 'null'],
                  description: 'The printed line total. Never a computed or derived figure.',
                },
                tax_code: { type: ['string', 'null'] },
              },
              required: ['line_text', 'pack_qty', 'size_unit'],
              additionalProperties: false,
            },
          },
          printed_subtotal: { type: ['number', 'null'] },
          printed_total: { type: ['number', 'null'], description: 'The printed final total.' },
          tax_summary: { type: ['string', 'null'] },
          uncertain_fields: {
            type: 'array',
            items: { type: 'string' },
            description: 'Every field you could not read confidently. Empty array if none.',
          },
        },
        required: ['line_items', 'printed_total', 'uncertain_fields'],
        additionalProperties: false,
      },
    },
    required: ['image_type', 'primary_content', 'description', 'description_detailed', 'transcription', 'receipt'],
    additionalProperties: false,
  },
};

export const DEFAULT_VISION_PROMPT =
  'You interpret one image and answer by calling read_receipt. ' +
  'Transcribe only: never calculate totals, sums, differences or unit prices, and never state ' +
  'whether a receipt balances. Never invent a value — use null and list the field in ' +
  'uncertain_fields. Receipts are often photographed rotated; read them upright regardless. ' +
  // Richer description is for images where seeing IS the point. On a receipt the line items are
  // the payload, and inviting prose there invites the model to narrate totals it should only read.
  'When primary_content is "non-text" or "mixed", also fill description_detailed: three to six ' +
  'sentences covering the main subject, setting, notable objects, what is happening, and the ' +
  'framing, quoting any visible text verbatim. Otherwise set it to null. ' +
  // Guardrails: this is an install image store, and pictures of people are normal in it.
  'Describe people only in generic terms ("a child", "two people at a table") and never infer ' +
  'identity, age, health, emotion, ethnicity, or relationships. Describe only what is visible; ' +
  'if something is unclear or cut off, say so rather than guessing.';

function isLineItem(value: unknown): value is ReadLineItem {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.line_text === 'string' &&
    typeof v.pack_qty === 'number' &&
    (v.size_unit === 'g' || v.size_unit === 'ml' || v.size_unit === 'each') &&
    (v.size_value === null || typeof v.size_value === 'number') &&
    (v.amount === null || typeof v.amount === 'number')
  );
}

function isImageReading(value: unknown): value is ImageReading {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.image_type !== 'receipt' && v.image_type !== 'document' && v.image_type !== 'scene') return false;
  if (typeof v.description !== 'string') return false;
  if (v.description_detailed !== null && typeof v.description_detailed !== 'string') return false;
  if (v.receipt === null || v.receipt === undefined) return true;
  const r = v.receipt as Record<string, unknown>;
  return (
    Array.isArray(r.line_items) &&
    r.line_items.every(isLineItem) &&
    Array.isArray(r.uncertain_fields) &&
    (r.printed_total === null || typeof r.printed_total === 'number')
  );
}

export async function readImage(
  llm: LlmProvider,
  image: LlmImageAttachment,
  options?: {
    systemPrompt?: string;
    signal?: AbortSignal;
    /** Overrides the default output budget. Receipts with many lines need a lot: measured on a
     *  79-line ALDI receipt, 3000 tokens produced an empty response with finish_reason 'length'
     *  and no tool call at all, which is indistinguishable from a provider failure. */
    maxTokens?: number;
  },
): Promise<{ reading: ImageReading; usage?: LlmUsage; modelName: string }> {
  // The prompt is an operator setting (vision_prompt), so it is passed in per call rather than
  // read from a constant at module load — an edit on the Vision page takes effect on the next run.
  const systemPrompt = options?.systemPrompt?.trim() || DEFAULT_VISION_PROMPT;
  // A dense receipt can need thousands of output tokens for its tool-call JSON. Under-budgeting
  // doesn't produce a short answer — it produces a truncated or empty one, so the budget is
  // generous by default and doubled once on a length finish rather than surfaced as a failure.
  const messages = [
    { role: 'system' as const, content: systemPrompt },
    { role: 'user' as const, content: 'Process this image.', images: [image] },
  ];

  let budget = options?.maxTokens ?? DEFAULT_MAX_TOKENS;
  let turn = await llm.complete(messages, [readReceiptTool], {
    forceTool: 'read_receipt',
    signal: options?.signal,
    maxTokens: budget,
  });

  if (turn.toolCalls.length === 0) {
    budget *= 2;
    turn = await llm.complete(messages, [readReceiptTool], {
      forceTool: 'read_receipt',
      signal: options?.signal,
      maxTokens: budget,
    });
  }

  const call = turn.toolCalls.find((c) => c.name === 'read_receipt');
  if (!call) {
    throw new Error(
      `readImage: model did not call read_receipt despite forceTool (after retrying with maxTokens ${budget})`,
    );
  }
  if (!isImageReading(call.arguments)) {
    throw new Error(`readImage: model's read_receipt call had an unexpected shape: ${JSON.stringify(call.arguments).slice(0, 500)}`);
  }
  // The rule is "detailed only when text isn't the subject". Enforce it here instead of trusting
  // the model to apply its own instruction: prose on a receipt is exactly the failure mode this
  // pipeline exists to avoid, so it is discarded rather than stored.
  const parsed = call.arguments;
  const reading = parsed.primary_content === 'text' && parsed.description_detailed !== null
    ? { ...parsed, description_detailed: null }
    : parsed;
  return { reading, usage: turn.usage, modelName: llm.name };
}

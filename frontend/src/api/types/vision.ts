/**
 * @file frontend/src/api/types/vision.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — hand-written vision-page response shapes
 * @description
 * The wire shapes for the Vision page (orchestrator/src/orchestrator/visionRoutes.ts): the
 * image-type and balance vocabularies, the model option and one connection's live catalogue,
 * the vision config, an ingested image summary, its lines and the ingest result. Balance
 * fields are nullable because only receipts carry a printed total to compare against.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * VisionImageType, VisionBalanceStatus — what an image is, and whether its totals reconcile
 * VisionModelOption, VisionProfileCatalog — a selectable model and a connection's catalogue
 * VisionConfig — prompt, default prompt, chosen/fallback model and image directory
 * VisionImageSummary — one ingested image with its extracted receipt fields
 * VisionLine — one extracted line item
 * VisionIngestResult — the ingest response with provider, dedupe flag and lines
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

// --- Vision page (orchestrator/src/orchestrator/visionRoutes.ts) --------------
export type VisionImageType = 'receipt' | 'document' | 'scene';
export type VisionBalanceStatus = 'ok' | 'flagged' | 'unverified';

export interface VisionModelOption {
  id: string;
  connectionId: string;
  connectionName: string;
  model: string;
}

/** One connection's live catalog, from GET /v1/vision/models. `error` means the connection
 *  couldn't be reached to list its models — the picker still offers `defaultModel`. */
export interface VisionProfileCatalog {
  connectionId: string;
  connectionName: string;
  defaultModel: string;
  models: { id: string; pricing?: { prompt: string; completion: string } }[];
  error?: string;
}

export interface VisionConfig {
  prompt: string;
  defaultPrompt: string;
  modelId: string | null;
  /** Tried once on a transport/quota failure. Null = no fallback. */
  fallbackModelId: string | null;
  models: VisionModelOption[];
  imageDir: string;
}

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

export interface VisionIngestResult {
  imageId: string;
  provider: string | null;
  fellBack: boolean;
  deduped: boolean;
  status: VisionBalanceStatus;
  computedSum: number;
  difference: number | null;
  lineCount: number;
  imageType: VisionImageType | null;
  description: string | null;
  descriptionDetailed: string | null;
  lines: VisionLine[];
}

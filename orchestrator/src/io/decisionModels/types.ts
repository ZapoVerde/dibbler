/**
 * @file orchestrator/src/io/decisionModels/types.ts
 * @stamp 2026-11-01
 * @architectural-role Pure Function — typed Decision Model boundary
 * @description
 * Vendor-neutral request/answer contract for bounded decisions (noul / choice / score), plus the
 * persistence shape. A Decision Model is either the native OpenRouter Decisions transport or a
 * named text connection (`llm-connection`) that answers the same typed questions through the
 * provider-neutral chat adapter. The connection reference is a stable id, so renaming a named
 * connection never breaks a Decision Model.
 *
 * @api-declaration
 * DecisionJson — any JSON value a decision state or criterion may carry.
 * DecisionEntry — one question/state entry: a string, a JSON array/object, or null.
 * NoulQuestion — yes/no question with optional instructions and true/false criteria text.
 * ChoiceQuestion — pick-one question over a named set of criteria.
 * ScoreQuestion — scoring slots with at least two criteria.
 * DecisionQuestion — union of the noul/choice/score question shapes.
 * DecisionQuestions — question set keyed by caller-chosen question id.
 * NoulAnswer — numeric answer to a noul question.
 * ChoiceAnswer — chosen key plus optional confidence and per-choice probabilities.
 * ScoreAnswer — numeric score with confidence, legend and probabilities.
 * DecisionAnswer — union of the three answer shapes.
 * DecisionRequest — state plus questions sent to a provider.
 * DecisionResult — model identifier, answers keyed by question id, optional token usage.
 * DecisionModelProviderKind — 'openrouter-decisions' native transport or 'llm-connection' named text connection.
 * DecisionModelRow — persisted model row, including the resolved connection name for pickers.
 * DecisionModelProfile — the subset needed to construct a runtime provider.
 * DecisionModelInit — create input; model and connectionId are optional.
 * DecisionModelPatch — partial update; connectionId may be set to null.
 * DecisionModelRemoveResult — 'ok' or 'not_found'.
 * DecisionModelStore — persistence boundary: list/create/update/remove/resolveById.
 * DecisionModelProvider — decide(request, options) transport boundary; options carries an AbortSignal.
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */

export type DecisionJson = string | number | boolean | null | DecisionJson[] | { [key: string]: DecisionJson };
export type DecisionEntry = string | DecisionJson[] | { [key: string]: DecisionJson } | null;

export interface NoulQuestion {
  type: 'noul';
  instructions?: DecisionEntry;
  criteria?: { true?: DecisionEntry; false?: DecisionEntry } | null;
}

export interface ChoiceQuestion {
  type: 'choice';
  instructions?: DecisionEntry;
  criteria: Record<string, DecisionEntry>;
}

export interface ScoreQuestion {
  type: 'score';
  instructions?: DecisionEntry;
  criteria: [DecisionEntry, DecisionEntry, ...DecisionEntry[]];
}

export type DecisionQuestion = NoulQuestion | ChoiceQuestion | ScoreQuestion;
export type DecisionQuestions = Record<string, DecisionQuestion>;

export type NoulAnswer = { type: 'noul'; noul: number };
export type ChoiceAnswer = {
  type: 'choice';
  choice: string;
  confidence?: number;
  probabilities?: Record<string, number>;
};
export type ScoreAnswer = {
  type: 'score';
  score: number;
  confidence: number;
  legend: Record<string, DecisionEntry>;
  probabilities: Record<string, number>;
};
export type DecisionAnswer = NoulAnswer | ChoiceAnswer | ScoreAnswer;

export interface DecisionRequest {
  state: DecisionEntry;
  questions: DecisionQuestions;
}

export interface DecisionResult {
  model: string;
  answers: Record<string, DecisionAnswer>;
  usage?: { input_tokens: number; output_tokens: number };
}

export type DecisionModelProviderKind = 'openrouter-decisions' | 'llm-connection';

export interface DecisionModelRow {
  id: string;
  name: string;
  provider: DecisionModelProviderKind;
  /** Stable llm_connections id for provider 'llm-connection'; null for native decisions. */
  connectionId: string | null;
  /** The connection's display name, when resolved, so a picker can show it without a second call. */
  connectionName: string | null;
  model: string;
  updatedAt: string;
}

export interface DecisionModelProfile {
  id: string;
  name: string;
  provider: DecisionModelProviderKind;
  connectionId: string | null;
  model: string;
}

export interface DecisionModelInit {
  name: string;
  provider: DecisionModelProviderKind;
  model?: string;
  connectionId?: string;
}

export interface DecisionModelPatch {
  name?: string;
  provider?: DecisionModelProviderKind;
  model?: string;
  connectionId?: string | null;
}

export type DecisionModelRemoveResult = 'ok' | 'not_found';

export interface DecisionModelStore {
  list(): Promise<DecisionModelRow[]>;
  create(init: DecisionModelInit): Promise<DecisionModelRow>;
  update(id: string, patch: DecisionModelPatch): Promise<DecisionModelRow | undefined>;
  remove(id: string): Promise<DecisionModelRemoveResult>;
  resolveById(id: string): Promise<DecisionModelProfile | undefined>;
}

export interface DecisionModelProvider {
  decide(request: DecisionRequest, options?: { signal?: AbortSignal }): Promise<DecisionResult>;
}

/**
 * @file frontend/src/api/types/personal.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — hand-written quote, goal, postmortem and checklist response shapes
 * @description
 * The wire shapes for the personal tools the standalone tabs render: quotes (and their punch
 * counter), taggable goals, postmortems with their factor vocabulary and pattern summary, and
 * scheduled checklists. A goal has no failure state because a postmortem never changes it;
 * `activeNow` is computed server-side in the checklist's own timezone.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * QuoteKind, Quote, PunchQuoteResult — a quote's kind, its row, and one punch's outcome
 * Goal, PostmortemFactor, Postmortem, PostmortemPatterns — a goal, the factor vocabulary,
 *   a postmortem row and the aggregated patterns
 * ChecklistItem, Checklist, CompleteChecklistItemResult — a checklist item, the scheduled
 *   checklist and one completion's outcome
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

/** One user-authored line in the standalone Quotes tab (the Quotes package). */
export type QuoteKind = 'quote' | 'key_point' | 'prompt';

export interface Quote {
  quoteId: string;
  line: string;
  kind: QuoteKind;
  source: string | null;
  tags: string[];
  punchCount: number;
  lastPunchedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PunchQuoteResult {
  found: boolean;
  quoteId: string;
  punchCount: number;
  lastPunchedAt: string;
}

/** A taggable goal. No failure state: a postmortem never changes it. */
export interface Goal {
  goalId: string;
  title: string;
  description: string | null;
  tags: string[];
  postmortemCount: number;
  createdAt: string;
  updatedAt: string;
}

/** The full stored vocabulary. 'alcohol' is legacy-only: retired from the picker, but older
 *  records still carry it so the wire type must accept it. */
export type PostmortemFactor = 'alcohol' | 'sleep' | 'bored' | 'angry' | 'other';

export interface Postmortem {
  postmortemId: string;
  goalId: string | null;
  goalTitle: string | null;
  factors: PostmortemFactor[];
  otherFactor: string | null;
  notes: string;
  occurredAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface PostmortemPatterns {
  days: number;
  since: string;
  total: number;
  byFactor: { factor: PostmortemFactor; count: number }[];
  byGoal: { goalId: string | null; title: string | null; count: number }[];
  pairs: { a: PostmortemFactor; b: PostmortemFactor; count: number }[];
}

/** One line in a personal checklist (plugins/checklists). `done` is for the current occurrence
 *  date only; the next occurrence starts unchecked. */
export interface ChecklistItem {
  itemId: string;
  label: string;
  position: number;
  done: boolean;
}

/** A scheduled personal checklist. `activeNow` is computed server-side in the checklist's own
 *  timezone from daysOfWeek + [startTime, endTime); the daily-brief widget asks for active only. */
export interface Checklist {
  checklistId: string;
  title: string;
  /** 0=Sunday .. 6=Saturday; empty means every day. */
  daysOfWeek: number[];
  /** "HH:MM"; end is exclusive, "24:00" is end of day. */
  startTime: string;
  endTime: string;
  timezone: string;
  active: boolean;
  activeNow: boolean;
  occurrenceDate: string;
  items: ChecklistItem[];
}

export interface CompleteChecklistItemResult {
  found: boolean;
  itemId: string;
  completed: boolean;
  occurrenceDate: string | null;
}

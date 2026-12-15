/**
 * @file orchestrator/src/io/hardcover/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the public Hardcover shapes the client hands to plugins
 * @description
 * The declarations that used to sit at the top of io/hardcover.ts, moved verbatim. Nothing here
 * computes: these are the shapes the catalogue client returns, the review input it accepts, and
 * the result it confirms with.
 *
 * Catalogue coverage is uneven and callers must respect it: `ratingsCount` is carried on every
 * book so a 4.1 from 8 ratings can be weighted differently from a 4.1 from 8,000, and
 * `description` is nullable because the long tail often has none. `similarBookIds` exists on
 * nearly every book, but for thin entries it is closer to generic genre neighbours than a real
 * similarity signal — the scorer is responsible for discounting it.
 *
 * @api-declaration
 * HardcoverBook, HardcoverMe, HardcoverUserBook, HardcoverPrivacy, SaveReviewInput,
 * SaveReviewResult, SetDescriptionResult — the data shapes
 * HardcoverClient — the interface createHardcoverClient() satisfies; one method per operation
 *
 * @contract
 *   assertions:
 *     purity:          pure (type declarations only)
 *     state_ownership: []
 *     external_io:     []
 */

export interface HardcoverBook {
  id: number;
  title: string;
  subtitle: string | null;
  description: string | null;
  authors: string[];
  rating: number | null;
  ratingsCount: number;
  pages: number | null;
  releaseYear: number | null;
  series: { name: string; position: number | null } | null;
  tags: string[];
  /** ~100 ordered ids, refreshed weekly by Hardcover. Thin books get generic neighbours. */
  similarBookIds: number[];
}

export interface HardcoverMe {
  id: number;
  username: string;
  admin: boolean;
  librarianRoles: string[];
}

export interface HardcoverUserBook {
  id: number;
  bookId: number;
  rating: number | null;
  reviewMarkdown: string | null;
  reviewHasSpoilers: boolean;
  privacySettingId: number;
  statusId: number;
  reviewedAt: string | null;
}

export type HardcoverPrivacy = 'private' | 'followers' | 'public';

export interface SaveReviewInput {
  bookId: number;
  reviewMarkdown: string;
  rating?: number | null;
  privacy?: HardcoverPrivacy;
  spoilers?: boolean;
  /** YYYY-MM-DD; defaults to today. */
  reviewedAt?: string;
}

export interface SaveReviewResult {
  userBookId: number;
  bookId: number;
  created: boolean;
  privacy: HardcoverPrivacy;
}

export interface SetDescriptionResult {
  bookId: number;
  title: string;
  description: string;
  warnings: string[];
}

export interface HardcoverClient {
  searchBooks(query: string, limit?: number): Promise<HardcoverBook[]>;
  getBook(id: number): Promise<HardcoverBook | null>;
  getBooks(ids: number[]): Promise<HardcoverBook[]>;
  getMe(): Promise<HardcoverMe>;
  getUserBook(bookId: number): Promise<HardcoverUserBook | null>;
  saveReview(input: SaveReviewInput): Promise<SaveReviewResult>;
  setDescription(bookId: number, description: string): Promise<SetDescriptionResult>;
}

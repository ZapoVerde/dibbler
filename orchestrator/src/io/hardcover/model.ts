/**
 * @file orchestrator/src/io/hardcover/model.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — raw GraphQL payloads in, Hardcover shapes out
 * @description
 * The mapping layer between Hardcover's Hasura-shaped rows and the types in types.ts. Moved
 * verbatim out of io/hardcover.ts. The raw interfaces are widened (`?`, `unknown`) on purpose:
 * Hasura can omit a column, return an object where an array was documented, or hand back numbers
 * as strings, and the normalisers exist so no plugin has to know that.
 *
 * It also carries the two id vocabularies the client must speak: Hardcover's user_book status ids
 * and its privacy setting ids. They were a comment and a lookup table in the client; keeping them
 * beside the normalisers means the review slice and the default-value logic cannot drift apart.
 *
 * @api-declaration
 * privacyFromId(id) -> HardcoverPrivacy — 1 public, 2 followers, anything else private
 * normalizeBook(raw) -> HardcoverBook — drops non-author contributions, dedupes names, coerces
 *   cached_tags (array or object) and cached_similar_book_ids, nulls empty strings
 * normalizeUserBook(raw) -> HardcoverUserBook — defaults privacy 3 (private) and status 3 (read)
 * RawBook / RawUserBook / RawContribution — the payload shapes these accept
 * STATUS_READ, PRIVACY_IDS — the id vocabularies, shared with reviews.ts
 *
 * @contract
 *   assertions:
 *     purity:          pure (no IO; plain data in, plain data out)
 *     state_ownership: []
 *     external_io:     []
 */

import type { HardcoverBook, HardcoverPrivacy, HardcoverUserBook } from './types.js';

/** Hardcover's user_book status ids: 1 want, 2 reading, 3 read, 4 paused, 5 DNF, 6 ignored. */
export const STATUS_READ = 3;

export const PRIVACY_IDS: Record<HardcoverPrivacy, number> = {
  public: 1,
  followers: 2,
  private: 3,
};

export function privacyFromId(id: number): HardcoverPrivacy {
  if (id === 1) return 'public';
  if (id === 2) return 'followers';
  return 'private';
}

export interface RawContribution {
  contribution?: string | null;
  author?: { name?: string | null } | null;
}

export interface RawBook {
  id: number;
  title?: string | null;
  subtitle?: string | null;
  description?: string | null;
  rating?: number | null;
  ratings_count?: number | null;
  pages?: number | null;
  release_year?: number | null;
  cached_similar_book_ids?: unknown;
  cached_tags?: unknown;
  contributions?: RawContribution[] | null;
  featured_book_series?: { position?: number | null; series?: { name?: string | null } | null } | null;
}

export interface RawUserBook {
  id: number;
  book_id: number;
  rating?: number | null;
  review_markdown?: string | null;
  review_has_spoilers?: boolean | null;
  privacy_setting_id?: number | null;
  status_id?: number | null;
  reviewed_at?: string | null;
}

export function normalizeBook(raw: RawBook): HardcoverBook {
  const authors: string[] = [];
  for (const contribution of raw.contributions ?? []) {
    const name = contribution?.author?.name?.trim();
    const role = contribution?.contribution?.toLowerCase();
    if (name && (!role || role === 'author') && !authors.includes(name)) authors.push(name);
  }

  const tags = Array.isArray(raw.cached_tags)
    ? raw.cached_tags.filter((t): t is string => typeof t === 'string')
    : raw.cached_tags && typeof raw.cached_tags === 'object'
      ? Object.keys(raw.cached_tags as Record<string, unknown>)
      : [];

  const similar = Array.isArray(raw.cached_similar_book_ids)
    ? raw.cached_similar_book_ids.map(Number).filter((n) => Number.isFinite(n))
    : [];

  return {
    id: raw.id,
    title: raw.title?.trim() || `Hardcover book ${raw.id}`,
    subtitle: raw.subtitle?.trim() || null,
    description: raw.description?.trim() || null,
    authors,
    rating: raw.rating ?? null,
    ratingsCount: raw.ratings_count ?? 0,
    pages: raw.pages ?? null,
    releaseYear: raw.release_year ?? null,
    series: raw.featured_book_series?.series?.name
      ? {
          name: raw.featured_book_series.series.name,
          position: raw.featured_book_series.position ?? null,
        }
      : null,
    tags,
    similarBookIds: similar,
  };
}

export function normalizeUserBook(raw: RawUserBook): HardcoverUserBook {
  return {
    id: raw.id,
    bookId: raw.book_id,
    rating: raw.rating ?? null,
    reviewMarkdown: raw.review_markdown ?? null,
    reviewHasSpoilers: Boolean(raw.review_has_spoilers),
    privacySettingId: raw.privacy_setting_id ?? 3,
    statusId: raw.status_id ?? STATUS_READ,
    reviewedAt: raw.reviewed_at ?? null,
  };
}

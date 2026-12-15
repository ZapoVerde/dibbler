/**
 * @file orchestrator/src/io/hardcover/reviews.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the two user_book mutations: insert and update a review
 * @description
 * `saveReview` and the two mutation documents it chooses between, moved verbatim out of
 * createHardcoverClient. It reads the existing user_book first (through the userBooks slice) to
 * decide insert vs update and to preserve fields the caller omitted.
 *
 * That read is the contract, not an optimisation: editing a review must not silently reset a
 * rating, spoiler flag or privacy setting the caller did not mention. Only an explicit value
 * overrides; otherwise the stored one is carried forward, defaulting to private when there is
 * nothing stored. Update goes through UserBookUpdateInput, which has no book_id — the row already
 * owns that relationship — while insert sends book_id with the same `common` object.
 *
 * Validation happens before the read, so an empty review or an out-of-range rating costs no
 * request. `reviewedAt` defaults to today in UTC (`toISOString`), matching Hardcover's date-only
 * column.
 *
 * @api-declaration
 * createHardcoverReviews(transport, deps) -> HardcoverReviews
 *   .saveReview(input) -> Promise<SaveReviewResult> — insert or update this account's user_book;
 *     returns `created: false` for an update and `created: true` for an insert, plus the resolved
 *     privacy
 * deps.getUserBook(bookId) — the userBooks slice's read, used to find the existing row
 *
 * @contract
 *   assertions:
 *     purity:          impure (GraphQL mutations via the transport)
 *     state_ownership: []
 *     external_io:     [api.hardcover.app]
 */

import { PRIVACY_IDS, STATUS_READ, privacyFromId } from './model.js';
import type { HardcoverTransport } from './transport.js';
import type { HardcoverUserBook, SaveReviewInput, SaveReviewResult } from './types.js';

const INSERT_USER_BOOK = `
  mutation InsertUserBook($object: UserBookCreateInput!) {
    insert_user_book(object: $object) { id error }
  }
`;

const UPDATE_USER_BOOK = `
  mutation UpdateUserBook($id: Int!, $object: UserBookUpdateInput!) {
    update_user_book(id: $id, object: $object) { id error }
  }
`;

export interface HardcoverReviews {
  saveReview(input: SaveReviewInput): Promise<SaveReviewResult>;
}

export function createHardcoverReviews(
  transport: HardcoverTransport,
  deps: { getUserBook(bookId: number): Promise<HardcoverUserBook | null> },
): HardcoverReviews {
  const { graphql } = transport;
  const { getUserBook } = deps;

  async function saveReview(input: SaveReviewInput): Promise<SaveReviewResult> {
    const review = input.reviewMarkdown?.trim();
    if (!review) throw new Error('A review needs non-empty text');
    if (input.rating !== undefined && input.rating !== null) {
      if (!(input.rating >= 0.5 && input.rating <= 5)) {
        throw new Error('rating must be between 0.5 and 5');
      }
    }

    const existing = await getUserBook(input.bookId);
    // Editing an existing review must not silently reset fields the caller omitted. Only an
    // explicit value overrides; otherwise the stored rating/privacy/spoiler flag is preserved.
    const privacy =
      input.privacy ??
      (existing ? privacyFromId(existing.privacySettingId) : 'private');
    const reviewedAt = input.reviewedAt ?? new Date().toISOString().slice(0, 10);
    const common = {
      rating: input.rating !== undefined ? input.rating : (existing?.rating ?? null),
      review_markdown: review,
      review_has_spoilers:
        input.spoilers !== undefined ? input.spoilers : (existing?.reviewHasSpoilers ?? false),
      privacy_setting_id: PRIVACY_IDS[privacy],
      status_id: STATUS_READ,
      reviewed_at: reviewedAt,
    };

    if (existing) {
      // Update path: UserBookUpdateInput has no book_id — the row already owns that relationship.
      const data = await graphql<{ update_user_book?: { id?: number | null; error?: string | null } }>(
        UPDATE_USER_BOOK,
        { id: existing.id, object: common },
      );
      const result = data.update_user_book;
      if (!result || result.error) {
        throw new Error(`Hardcover rejected the review: ${result?.error ?? 'no result'}`);
      }
      if (result.id == null) throw new Error('Hardcover did not return a user_book id');
      return { userBookId: result.id, bookId: input.bookId, created: false, privacy };
    }

    const data = await graphql<{ insert_user_book?: { id?: number | null; error?: string | null } }>(
      INSERT_USER_BOOK,
      { object: { book_id: input.bookId, ...common } },
    );
    const result = data.insert_user_book;
    if (!result || result.error) {
      throw new Error(`Hardcover rejected the review: ${result?.error ?? 'no result'}`);
    }
    if (result.id == null) throw new Error('Hardcover did not return a user_book id');
    return { userBookId: result.id, bookId: input.bookId, created: true, privacy };
  }

  return { saveReview };
}

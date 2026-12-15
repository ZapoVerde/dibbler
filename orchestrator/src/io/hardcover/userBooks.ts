/**
 * @file orchestrator/src/io/hardcover/userBooks.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the token's account identity and its user_book for a book
 * @description
 * Two reads that always travel together: who this token belongs to, and what that account has
 * recorded for one book. Moved verbatim out of createHardcoverClient. Normalisation lives in
 * model.ts.
 *
 * `me` is stable for a boot-lifetime token, so the promise is cached in the closure. That is the
 * only memory this module owns, and it is why it is a Stateful Owner of exactly one thing rather
 * than of the catalogue: every review lookup would otherwise spend a request rediscovering the
 * same user id. A failed lookup is cached too, by keeping the promise — the caller sees the same
 * rejection on every retry in that process, and a restart is the recovery.
 *
 * @api-declaration
 * createHardcoverUserBooks(transport) -> HardcoverUserBooks
 *   .getMe() -> Promise<HardcoverMe> — the account behind the token; throws if the token has none
 *   .getUserBook(bookId) -> Promise<HardcoverUserBook | null> — null when this account has not
 *     touched the book
 *
 * @contract
 *   assertions:
 *     purity:          impure (GraphQL via the transport)
 *     state_ownership: [the memoised `me` promise for the life of this client]
 *     external_io:     [api.hardcover.app]
 */

import { normalizeUserBook, type RawUserBook } from './model.js';
import type { HardcoverTransport } from './transport.js';
import type { HardcoverMe, HardcoverUserBook } from './types.js';

const ME_QUERY = `
  query Me {
    me { id username admin librarian_roles }
  }
`;

const USER_BOOK_QUERY = `
  query UserBook($bookId: Int!, $userId: Int!) {
    user_books(where: { book_id: { _eq: $bookId }, user_id: { _eq: $userId } }, limit: 1) {
      id
      book_id
      rating
      review_markdown
      review_has_spoilers
      privacy_setting_id
      status_id
      reviewed_at
    }
  }
`;

export interface HardcoverUserBooks {
  getMe(): Promise<HardcoverMe>;
  getUserBook(bookId: number): Promise<HardcoverUserBook | null>;
}

export function createHardcoverUserBooks(transport: HardcoverTransport): HardcoverUserBooks {
  const { graphql } = transport;

  // `me` is stable for a boot-lifetime token; cache the promise so every review lookup does not
  // spend a request discovering the same user id.
  let mePromise: Promise<HardcoverMe> | null = null;

  async function getMe(): Promise<HardcoverMe> {
    if (!mePromise) {
      mePromise = graphql<{
        me?: Array<{ id: number; username: string; admin?: boolean; librarian_roles?: string[] | null }>;
      }>(ME_QUERY, {}).then((data) => {
        const me = data.me?.[0];
        if (!me) throw new Error('Hardcover returned no account for this token');
        return {
          id: me.id,
          username: me.username,
          admin: Boolean(me.admin),
          librarianRoles: me.librarian_roles ?? [],
        };
      });
    }
    return mePromise;
  }

  async function getUserBook(bookId: number): Promise<HardcoverUserBook | null> {
    const me = await getMe();
    const data = await graphql<{ user_books?: RawUserBook[] }>(USER_BOOK_QUERY, {
      bookId,
      userId: me.id,
    });
    const row = data.user_books?.[0];
    return row ? normalizeUserBook(row) : null;
  }

  return { getMe, getUserBook };
}

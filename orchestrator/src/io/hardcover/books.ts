/**
 * @file orchestrator/src/io/hardcover/books.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — catalogue reads: search, one book, many books
 * @description
 * The book family of the catalogue client: the three query documents and the methods that use
 * them, moved verbatim out of createHardcoverClient. Normalisation lives in model.ts; this file
 * only builds variables, calls GraphQL, and puts results back in the caller's order.
 *
 * `getBooks` preserves the order of the ids it was given and silently drops ids Hardcover does
 * not know — the scorer depends on that alignment. It returns early on an empty list so a caller
 * with nothing to resolve spends no request. `searchBooks` clamps the page size to 1..25 because
 * that is what the Typesense-backed search endpoint accepts.
 *
 * `logHardcoverMiss` rides along because it is the same concern: a book id that resolved to
 * nothing. Tools want that log line without importing the client, so it stays a plain export.
 *
 * @api-declaration
 * createHardcoverBooks(transport) -> HardcoverBooks
 *   .searchBooks(query, limit?) -> HardcoverBook[] — ordered as Hardcover ranked them
 *   .getBook(id) -> HardcoverBook | null
 *   .getBooks(ids) -> HardcoverBook[] — ordered as the ids were given, missing ids dropped
 * logHardcoverMiss(id) — log one line for a catalogue id that resolved to no book
 *
 * @contract
 *   assertions:
 *     purity:          impure (GraphQL via the transport)
 *     state_ownership: []
 *     external_io:     [api.hardcover.app]
 */

import { log } from '../logger.js';
import { normalizeBook, type RawBook } from './model.js';
import type { HardcoverTransport } from './transport.js';
import type { HardcoverBook } from './types.js';

const BOOK_FIELDS = `
  id
  title
  subtitle
  description
  rating
  ratings_count
  pages
  release_year
  cached_similar_book_ids
  cached_tags
  contributions { contribution author { name } }
  featured_book_series { position series { name } }
`;

const SEARCH_QUERY = `
  query Search($query: String!, $perPage: Int!) {
    search(query: $query, query_type: "Book", per_page: $perPage) { ids }
  }
`;

const BOOKS_BY_ID_QUERY = `
  query BooksById($ids: [Int!]!) {
    books(where: { id: { _in: $ids } }, limit: 100) { ${BOOK_FIELDS} }
  }
`;

const BOOK_BY_PK_QUERY = `
  query BookByPk($id: Int!) {
    books_by_pk(id: $id) { ${BOOK_FIELDS} }
  }
`;

export interface HardcoverBooks {
  searchBooks(query: string, limit?: number): Promise<HardcoverBook[]>;
  getBook(id: number): Promise<HardcoverBook | null>;
  getBooks(ids: number[]): Promise<HardcoverBook[]>;
}

export function createHardcoverBooks(transport: HardcoverTransport): HardcoverBooks {
  const { graphql } = transport;

  async function getBooks(ids: number[]): Promise<HardcoverBook[]> {
    if (ids.length === 0) return [];
    const data = await graphql<{ books?: RawBook[] }>(BOOKS_BY_ID_QUERY, { ids });
    const byId = new Map((data.books ?? []).map((raw) => [raw.id, normalizeBook(raw)]));
    return ids.map((id) => byId.get(id)).filter((b): b is HardcoverBook => Boolean(b));
  }

  async function getBookById(id: number): Promise<HardcoverBook | null> {
    const data = await graphql<{ books_by_pk?: RawBook | null }>(BOOK_BY_PK_QUERY, { id });
    return data.books_by_pk ? normalizeBook(data.books_by_pk) : null;
  }

  return {
    async searchBooks(query, limit = 10) {
      const perPage = Math.max(1, Math.min(25, Math.trunc(limit)));
      const data = await graphql<{ search?: { ids?: Array<number | string> } | null }>(SEARCH_QUERY, {
        query,
        perPage,
      });
      const ids = (data.search?.ids ?? [])
        .map(Number)
        .filter((n) => Number.isFinite(n))
        .slice(0, perPage);
      return getBooks(ids);
    },

    getBook: getBookById,
    getBooks,
  };
}

/** Shared by tools that want the log line without importing the client module themselves. */
export function logHardcoverMiss(id: number): void {
  log.info(`hardcover: no book with id ${id}`);
}

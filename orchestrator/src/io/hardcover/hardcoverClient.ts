/**
 * @file orchestrator/src/io/hardcover/hardcoverClient.ts
 * @stamp 2026-11-10
 * @architectural-role Orchestrator — composes the Hardcover slices into one HardcoverClient
 * @description
 * The composer for the client that used to be one 483-line file. It builds the transport once,
 * then the slices in dependency order (books, userBooks, reviews, descriptions) and returns one
 * object matching the HardcoverClient interface. It owns no state and performs no IO itself;
 * every method on the returned object is a slice's own function, unchanged by composition.
 *
 * Construction order is the call-order contract: reviews receives userBooks' getUserBook, so
 * saveReview still reads the existing row before choosing insert or update, and descriptions
 * receives books' getBook, so setDescription still refuses to overwrite a non-empty field.
 *
 * Read-only on purpose. The token is scoped to `read:catalog` except for the two writes the
 * platform explicitly performs (a review on the user's own shelf, an appender-role description).
 * Adding another write would be a deliberate change to that contract, not an implementation
 * detail. The token arrives already decrypted from io/providerCredentials.ts; nothing here reads
 * env or the database. The façade at io/hardcover.ts re-exports createHardcoverClient from here.
 *
 * @api-declaration
 * createHardcoverClient({ token, endpoint?, fetchImpl? }) -> HardcoverClient
 *   .searchBooks(query, limit?) -> HardcoverBook[] — ordered as Hardcover ranked them
 *   .getBook(id) -> HardcoverBook | null
 *   .getBooks(ids) -> HardcoverBook[] — ordered as the ids were given, missing ids dropped
 *   .getMe() -> HardcoverMe — the account behind the token, memoised per client
 *   .getUserBook(bookId) -> HardcoverUserBook | null
 *   .saveReview(input) -> SaveReviewResult — insert or update, preserving omitted fields
 *   .setDescription(bookId, description) -> SetDescriptionResult — appender role, empty fields only
 *
 * @contract
 *   assertions:
 *     purity:          impure (builds the module that calls api.hardcover.app)
 *     state_ownership: []
 *     external_io:     []
 */

import { createHardcoverBooks } from './books.js';
import { createHardcoverDescriptions } from './descriptions.js';
import { createHardcoverReviews } from './reviews.js';
import { createHardcoverTransport } from './transport.js';
import type { HardcoverClient } from './types.js';
import { createHardcoverUserBooks } from './userBooks.js';

export function createHardcoverClient(options: {
  token: string;
  endpoint?: string;
  fetchImpl?: typeof fetch;
}): HardcoverClient {
  const transport = createHardcoverTransport(options);
  const books = createHardcoverBooks(transport);
  const userBooks = createHardcoverUserBooks(transport);
  const reviews = createHardcoverReviews(transport, { getUserBook: userBooks.getUserBook });
  const descriptions = createHardcoverDescriptions(transport, { getBook: books.getBook });

  return {
    searchBooks: books.searchBooks,
    getBook: books.getBook,
    getBooks: books.getBooks,
    getMe: userBooks.getMe,
    getUserBook: userBooks.getUserBook,
    saveReview: reviews.saveReview,
    setDescription: descriptions.setDescription,
  };
}

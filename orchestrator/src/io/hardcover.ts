/**
 * @file orchestrator/src/io/hardcover.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the Hardcover client modules
 * @description
 * The catalogue behind the recommendation pipeline. Hardcover's API is GraphQL and the same
 * endpoint its own apps use; the client knows only the operations the platform needs (search ids,
 * books by id, the token's account, one user_book, a review, a description) and normalises their
 * shapes so plugins never see Hasura/Typesense quirks.
 *
 * This file used to be that client in full. It is now a façade: the declarations live in
 * io/hardcover/types.ts, the raw-payload mappings in model.ts, the HTTP POST in transport.ts, and
 * the operation families in books.ts, userBooks.ts, reviews.ts and descriptions.ts, composed by
 * hardcoverClient.ts. Plugins import this path as `@dibbler/orchestrator/hardcover`, so it
 * re-exports exactly the names the pre-split file exported and nothing else; importers never
 * learned where the behaviour moved.
 *
 * Read-only on purpose. The token is scoped to `read:catalog`, and the pipeline never needs to
 * write to a shared community catalogue; adding a write method would be a deliberate change to
 * that contract, not an implementation detail.
 *
 * A re-export is pure: this file names the modules that call api.hardcover.app, it does not call
 * it. Labelling it an IO Wrapper or an Orchestrator would credit it with behaviour it does not
 * have.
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
 * logHardcoverMiss(id) — one log line for a catalogue id that resolved to no book
 * HardcoverBook, HardcoverMe, HardcoverUserBook, HardcoverPrivacy, SaveReviewInput,
 * SaveReviewResult, SetDescriptionResult, HardcoverClient — re-exported from types.ts
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export { createHardcoverClient } from './hardcover/hardcoverClient.js';
export { logHardcoverMiss } from './hardcover/books.js';
export type {
  HardcoverBook,
  HardcoverClient,
  HardcoverMe,
  HardcoverPrivacy,
  HardcoverUserBook,
  SaveReviewInput,
  SaveReviewResult,
  SetDescriptionResult,
} from './hardcover/types.js';

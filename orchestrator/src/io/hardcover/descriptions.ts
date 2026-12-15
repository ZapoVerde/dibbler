/**
 * @file orchestrator/src/io/hardcover/descriptions.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — fill an empty catalogue description (appender role)
 * @description
 * `setDescription` and its mutation document, moved verbatim out of createHardcoverClient. It
 * reads the book first and refuses when a description already exists, before the API gets the
 * chance to decide.
 *
 * That refusal is the module's point: the token holds the appender role, which only fills empty
 * fields. Overwriting a community blurb is a different action from contributing a missing one, so
 * the check states which book blocked it and why rather than letting the API produce a generic
 * rejection. Warnings from a successful update are returned, not logged — the caller decides
 * whether the contribution needs a human's attention.
 *
 * @api-declaration
 * createHardcoverDescriptions(transport, deps) -> HardcoverDescriptions
 *   .setDescription(bookId, description) -> Promise<SetDescriptionResult> — throws for an empty
 *     text, an unknown id, or a book that already has a description; returns Hardcover's warnings
 * deps.getBook(id) — the books slice's read, used to check the field is empty
 *
 * @contract
 *   assertions:
 *     purity:          impure (GraphQL mutation via the transport)
 *     state_ownership: []
 *     external_io:     [api.hardcover.app]
 */

import type { HardcoverTransport } from './transport.js';
import type { HardcoverBook, SetDescriptionResult } from './types.js';

const UPDATE_BOOK_DESCRIPTION = `
  mutation UpdateBookDescription($id: Int!, $book: BookInput!) {
    update_book(id: $id, book: $book) { id errors warnings }
  }
`;

export interface HardcoverDescriptions {
  setDescription(bookId: number, description: string): Promise<SetDescriptionResult>;
}

export function createHardcoverDescriptions(
  transport: HardcoverTransport,
  deps: { getBook(id: number): Promise<HardcoverBook | null> },
): HardcoverDescriptions {
  const { graphql } = transport;
  const { getBook: getBookById } = deps;

  async function setDescription(bookId: number, description: string): Promise<SetDescriptionResult> {
    const text = description?.trim();
    if (!text) throw new Error('A description cannot be empty');

    const book = await getBookById(bookId);
    if (!book) throw new Error(`No Hardcover book with id ${bookId}`);
    if (book.description?.trim()) {
      // The appender role only fills empty fields. Refuse before the API does, and say why:
      // overwriting a community blurb is a different action from contributing a missing one.
      throw new Error(
        `"${book.title}" already has a description. The appender role can only fill empty fields, ` +
          'so this would overwrite shared catalogue data.',
      );
    }

    const data = await graphql<{
      update_book?: { id?: number | null; errors?: string[] | null; warnings?: string[] | null };
    }>(UPDATE_BOOK_DESCRIPTION, { id: bookId, book: { dto: { description: text } } });
    const result = data.update_book;
    if (!result) throw new Error('Hardcover returned no update result');
    if (result.errors?.length) throw new Error(`Hardcover rejected the description: ${result.errors.join('; ')}`);
    return { bookId, title: book.title, description: text, warnings: result.warnings ?? [] };
  }

  return { setDescription };
}

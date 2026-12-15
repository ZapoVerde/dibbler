/**
 * @file frontend/src/lib/booksSections.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the internal tabs of the Books workspace
 * @description
 * Book, Downloaded, Reading record and IRC all belong to one top-level Books tab. Keeping the
 * section names in one type lets useTabs fold persisted standalone Book/IRC tabs into Books without
 * importing the view component (and its CSS or hooks) into the tab store.
 *
 * @api-declaration
 *   BooksSection — 'book' | 'library' | 'records' | 'irc'
 *
 * @contract
 *   assertions:
 *     purity:          pure (a type only)
 *     state_ownership: []
 *     external_io:     []
 */

export type BooksSection = 'book' | 'library' | 'records' | 'irc';

export const BOOKS_SECTION_TITLES: Record<BooksSection, string> = {
  book: 'Book',
  library: 'Downloaded',
  records: 'Reading record',
  irc: 'IRC',
};

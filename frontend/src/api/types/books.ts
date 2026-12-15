/**
 * @file frontend/src/api/types/books.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — hand-written reading-record, library and progress shapes
 * @description
 * The wire shapes for the Books view: the reading record and its status/sort vocabularies, the
 * reader format chosen by file extension, stored progress, and the downloaded-book library
 * projected from the IRC download history. `progress.position` is opaque to the server (EPUB
 * CFI, PDF page, audio seconds or text offset), and `readable` is false for formats this
 * browser cannot render or files no longer on the server.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * BookRecordStatus, BookRecordSort, BookRecord, BookRecordList — the reading record's
 *   vocabularies, row and list
 * BookFileFormat, BookProgress — the reader family and a stored position
 * DownloadedBook, BookLibrary, LatestBookResponse — a library row, the whole library and the
 *   most recently opened book
 * BookProgressPatch, BookProgressResponse — the write payload and its response
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { IrcDownloadStatus } from './irc.js';

// --- Books (orchestrator/src/server/bookRoutes.ts, io/bookLibrary.ts, io/bookRecords.ts) ---

export type BookRecordStatus =
  | 'read'
  | 'currently-reading'
  | 'to-read'
  | 'did-not-finish'
  | 'paused';

export type BookRecordSort = 'rating' | 'title' | 'recent' | 'finished';

/** GET /v1/books — one row from the `books` reading record (0092). */
export interface BookRecord {
  bookId: string;
  title: string;
  authors: string[];
  rating: number | null;
  status: BookRecordStatus;
  review: string | null;
  isbn: string | null;
  format: string | null;
  pages: number | null;
  releaseYear: number | null;
  coverUrl: string | null;
  tags: string[];
  moods: string[];
  owned: boolean | null;
  dateFinished: string | null;
  dateAdded: string | null;
  source: string;
}

export interface BookRecordList {
  books: BookRecord[];
}

/** Reader family chosen by the file extension; see orchestrator/src/util/bookFiles.ts. */
export type BookFileFormat =
  | 'epub'
  | 'pdf'
  | 'mobi'
  | 'azw3'
  | 'fb2'
  | 'cbz'
  | 'cbr'
  | 'audio'
  | 'text';

export interface BookProgress {
  bookKey: string;
  /** The download row this position was last written from; survives a re-fetch of that row. */
  downloadId: string | null;
  /** Opaque to the server: EPUB CFI, PDF page, audio seconds, or text scroll offset. */
  position: string | null;
  percent: number;
  finished: boolean;
  updatedAt: string;
}

/** GET /v1/books/library — a downloaded book projected from the IRC download history. */
export interface DownloadedBook {
  bookKey: string;
  downloadId: string;
  title: string;
  offeredName: string;
  filename: string;
  extension: string;
  format: BookFileFormat;
  byteSize: number;
  sha256: string | null;
  status: IrcDownloadStatus;
  /** False when the file cannot be rendered in this browser (CBR) or is no longer on the server. */
  readable: boolean;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  fileDeletedAt: string | null;
  /** Who served the original request, and the exact line to re-issue if the file expired. */
  bot: string | null;
  channel: string;
  restoreLine: string;
  progress: BookProgress | null;
}

export interface BookLibrary {
  books: DownloadedBook[];
}

/** GET /v1/books/latest — the most recently opened book, or null. */
export interface LatestBookResponse {
  book: DownloadedBook | null;
}

export interface BookProgressPatch {
  bookKey: string;
  downloadId?: string | null;
  format?: string | null;
  position?: string | null;
  percent?: number;
  finished?: boolean;
}

export interface BookProgressResponse {
  progress: BookProgress;
}

/**
 * @file frontend/src/api/clientBooks.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — book records, library, latest book, cover bytes and reading progress
 * @description
 * The Books workspace's routes. Covers are bytes, not JSON: a 404 resolves as null (the book has
 * no usable jacket) because an <img src> cannot carry the bearer key and the caller needs an
 * object URL. Progress is keyed by the reader's file identity.
 *
 * @api-declaration
 * listBookRecords, listBookLibrary, getLatestBook, fetchBookCover, saveBookProgress
 *
 * @contract
 *   assertions:
 *     purity:          impure — every function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

import { ApiError, authHeaders, jsonRequest, parseErrorBody } from './clientHttp';
import type { BookLibrary, BookProgressPatch, BookProgressResponse, BookRecordList, BookRecordSort, BookRecordStatus, LatestBookResponse } from './types';

// --- Books -------------------------------------------------------------------------------------

/** GET /v1/books — the member's own reading record, with the view's server-side filters. */
export function listBookRecords(
  apiKey: string | null,
  filters?: { search?: string; status?: BookRecordStatus; sort?: BookRecordSort; limit?: number },
): Promise<BookRecordList> {
  const params = new URLSearchParams();
  if (filters?.search?.trim()) params.set('search', filters.search.trim());
  if (filters?.status) params.set('status', filters.status);
  if (filters?.sort) params.set('sort', filters.sort);
  if (filters?.limit) params.set('limit', String(filters.limit));
  const query = params.size > 0 ? `?${params.toString()}` : '';
  return jsonRequest<BookRecordList>(`/v1/books${query}`, apiKey);
}

/** GET /v1/books/library — downloaded book files projected from the IRC download history. */
export function listBookLibrary(apiKey: string | null): Promise<BookLibrary> {
  return jsonRequest<BookLibrary>('/v1/books/library', apiKey);
}

/** GET /v1/books/latest — the most recently opened book, with its file status verified. */
export function getLatestBook(apiKey: string | null): Promise<LatestBookResponse> {
  return jsonRequest<LatestBookResponse>('/v1/books/latest', apiKey);
}

/** GET /v1/books/:id/cover — the extracted jacket, or null when the file has no usable cover.
 *  Bytes, not JSON: an <img src> cannot carry the bearer key, so the caller makes an object URL. */
export async function fetchBookCover(
  downloadId: string,
  version: string,
  apiKey: string | null,
): Promise<Blob | null> {
  const res = await fetch(
    `/v1/books/${encodeURIComponent(downloadId)}/cover?v=${encodeURIComponent(version)}`,
    { headers: authHeaders(apiKey) },
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.blob();
}

/** PUT /v1/books/progress — the reader's position for one book, keyed by the file identity. */
export function saveBookProgress(
  patch: BookProgressPatch,
  apiKey: string | null,
): Promise<BookProgressResponse> {
  return jsonRequest<BookProgressResponse>('/v1/books/progress', apiKey, {
    method: 'PUT',
    body: patch,
  });
}

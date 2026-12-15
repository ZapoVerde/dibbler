/**
 * @file frontend/src/api/types/irc.ts
 * @stamp 2026-11-13
 * @architectural-role Pure Function — hand-written response shapes for IRC settings, connections, search and downloads
 * @description
 * The wire shapes for the IRC integration: the DB-backed settings row and its patch, named
 * connections, the non-secret status the Ask tab reads, the search-library tool results, and
 * the Downloads-tab history rows. Empty settings strings mean "not set / use the env
 * fallback", which is how the Setup tab clears a field; a download row outlives its file, so
 * `file_missing` with the file gone is the retryable state.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * IrcSettings, IrcSettingsPatch, IrcStatus — current config, its partial snake_case patch, and
 *   the non-secret subset
 * IrcConnection, IrcConnectionList, IrcConnectionPatch — one server/channel pair, the list
 *   with its active id, and the camelCase patch
 * IrcSearchResult, IrcIndexResult, IrcDirectSearchResult, IrcDirectDownloadResult — the
 *   channel and direct search/download tool outcomes
 * IrcDownloadStatus, IrcDownloadEntry, IrcDownloadList, IrcDownloadRetryResult — the durable
 *   download history and a retry's outcome
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

// orchestrator/src/io/ircSettings.ts getIrcSettings() — non-secret, DB-backed IRC config.
// Empty strings mean "not set / use the env fallback", which is how the Setup tab clears a field.
// When a named connection is active these fields are its values, and activeConnectionId/name say so.
export interface IrcSettings {
  server: string;
  port: number;
  tls: boolean;
  nick: string;
  channel: string;
  searchCommand: string;
  directSearchCommand: string;
  lineTemplate: string;
  dccSender: string;
  firstWords: string[];
  downloadDir: string;
  configured: boolean;
  activeConnectionId: string | null;
  connectionName: string | null;
}

// orchestrator/src/io/ircConnections.ts IrcConnectionRow — one selectable server + channel pair.
export interface IrcConnection {
  id: string;
  name: string;
  server: string;
  channel: string;
  port: number;
  tls: boolean;
  nick: string;
  searchCommand: string;
  directSearchCommand: string;
  lineTemplate: string;
  dccSender: string;
  lineStrategy: 'first' | 'match' | 'index';
  lineIndex: number;
  firstWords: string[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// GET /v1/irc-connections
export interface IrcConnectionList {
  connections: IrcConnection[];
  activeId: string | null;
}

// POST /v1/irc-connections — camelCase, since this is a row shape rather than a settings patch.
export interface IrcConnectionPatch {
  name?: string;
  server?: string;
  channel?: string;
  port?: number;
  tls?: boolean;
  nick?: string;
  searchCommand?: string;
  directSearchCommand?: string;
  lineTemplate?: string;
  dccSender?: string;
  firstWords?: string[];
}

// orchestrator/src/io/ircSettings.ts getIrcStatus() — the non-secret subset the Ask tab reads
// with an ordinary shared key rather than the admin key.
export interface IrcStatus {
  configured: boolean;
  channel: string | null;
  firstWords: string[];
  downloadDir: string;
  connectionName: string | null;
}

// POST /v1/irc-settings — snake_case, a partial patch.
export interface IrcSettingsPatch {
  server?: string;
  port?: number;
  tls?: boolean;
  nick?: string;
  channel?: string;
  search_command?: string;
  direct_search_command?: string;
  line_template?: string;
  dcc_sender?: string;
  first_words?: string[];
}

// POST /v1/tools/download_library_book — the projected tool response. The channel, pasted command,
// server path, sha256 and timing stay server-side in the download history row, where the Downloads
// tab can show them; the model only needs to confirm what landed.
export interface IrcSearchResult {
  downloaded: true;
  book: string;
  bytes: number;
  download_id?: string;
}

// POST /v1/tools/search_library — one `request` per book, and nothing else. `request` is the exact
// string to pass to download_library_book; channel/index/source diagnostics are deliberately absent.
export interface IrcIndexResult {
  query: string;
  results: { request: string }[];
  total: number;
  offset: number;
  truncated: boolean;
}

// The Books package's directIrcSession.ts runDirectSearch()'s return shape (extracted to
// plugins-ext/books). `source` says whether the
// bot offered its results file or answered in chat; `index` is present only for the former.
export interface IrcDirectSearchResult {
  query: string;
  bot: string;
  channel: string;
  source: 'index' | 'text';
  index?: { filename: string; bytes: number; lines: number };
  total: number;
  offset: number;
  rows: { line_index: number; line_number: number; first_word: string; line: string }[];
  truncated: boolean;
  elapsed_ms: number;
}

// The Books package's directIrcSession.ts runDirectDownload()'s return shape (plugins-ext/books).
export interface IrcDirectDownloadResult {
  bot: string;
  channel: string;
  pasted: { line: string; sent: string };
  saved: { path: string; filename: string; offeredName: string; bytes: number; sha256: string };
  download_id?: string;
  elapsed_ms: number;
}

// orchestrator/src/io/ircDownloads.ts IrcDownloadRow — one Downloads-tab history entry. The row
// outlives the file: status 'file_missing' with the file gone is the retryable state.
export type IrcDownloadStatus = 'complete' | 'file_missing' | 'retrying' | 'retry_failed';

export interface IrcDownloadEntry {
  id: string;
  kind: 'channel' | 'direct';
  channel: string;
  bot: string | null;
  query: string | null;
  line: string;
  sent: string;
  filename: string;
  offeredName: string;
  filePath: string;
  byteSize: number;
  sha256: string | null;
  status: IrcDownloadStatus;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  fileDeletedAt: string | null;
}

// GET /v1/irc-downloads
export interface IrcDownloadList {
  downloads: IrcDownloadEntry[];
}

// The Books package's ircDownloadsTool.ts runIrcDownloadRetry()'s return shape (plugins-ext/books).
export interface IrcDownloadRetryResult {
  download: IrcDownloadEntry;
  recovered: boolean;
}

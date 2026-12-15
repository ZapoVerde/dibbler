/**
 * @file orchestrator/src/orchestrator/turnStatus.ts
 * @stamp 2026-11-06
 * @architectural-role Stateful Owner — the ambient "what is this turn doing right now" status
 * @description
 * runTurn (loop.ts) can take several tool rounds before it has a reply, and the chat endpoint is
 * a single blocking POST — the client has nothing to
 * read mid-turn. This is a side channel, not a response body: loop.ts writes the current tool's
 * label (describeToolCall.ts) here, keyed by taskId (a chat_id for the persisted-session path),
 * and httpServer.ts's GET /v1/chat/status route lets the frontend poll it independently while the
 * real POST is still in flight. In-memory only, single-orchestrator-process scoped, same as
 * io/llm/callContext.ts's AsyncLocalStorage neighbor — a lost status on restart is fine, it's a
 * "still thinking" hint, not the canonical record (principles.md §1).
 *
 * The second thing this owns is the turn's **downloads**: the ids of files a tool produced, so the
 * chat page can offer/save them. A tool result is only ever fed back to the model (loop.ts), never
 * to the browser, so without a side channel the page cannot know that an IRC download just landed.
 * loop.ts notes any result carrying a `download_id`, and the status route hands the list back with
 * the label. It is deliberately not a general artifact registry: a tool that already persists its
 * own row is the only thing this needs to surface.
 *
 * Lifecycle, and why the two maps differ: the label dies with the turn (`clearTurnStatus`), because
 * a stale "Downloading a file" beside an idle composer is noise. The downloads list deliberately
 * outlives it until `beginTurnStatus` opens the next turn, so a poll that lands after the final
 * round still sees the file and can save it. The list is capped and per-task, so this cannot grow
 * without bound.
 *
 * @api-declaration
 * beginTurnStatus(taskId) — start a turn: clear its label and its downloads
 * setTurnStatus(taskId, label) — overwrites the current label for that task
 * clearTurnStatus(taskId) — removes the label; the downloads list stays for the next poll
 * getTurnStatus(taskId) — the current label, or undefined if none/already cleared
 * noteTurnDownload(taskId, downloadId) — record a file a tool produced this turn (deduplicated)
 * getTurnDownloads(taskId) — the ids recorded this turn, oldest first
 *
 * @contract
 *   assertions:
 *     purity:          impure (owns the maps)
 *     state_ownership: [the taskId -> label map, the taskId -> download ids map]
 *     external_io:     []
 */

/** A chat cannot plausibly surface more than a handful in one turn; the cap is a leak guard. */
const MAX_DOWNLOADS_PER_TURN = 8;
/** Turns whose download list is still held. The list outlives its turn's label by design (so a
 *  late poll can still save the file), which makes the map itself the thing to bound: a chat that
 *  never runs another turn would otherwise keep its ids for the life of the process. */
const MAX_TRACKED_TURNS = 200;

const status = new Map<string, string>();
const downloads = new Map<string, string[]>();

export function beginTurnStatus(taskId: string): void {
  status.delete(taskId);
  downloads.delete(taskId);
}

export function setTurnStatus(taskId: string, label: string): void {
  status.set(taskId, label);
}

export function clearTurnStatus(taskId: string): void {
  status.delete(taskId);
}

export function getTurnStatus(taskId: string): string | undefined {
  return status.get(taskId);
}

export function noteTurnDownload(taskId: string, downloadId: string): void {
  const list = downloads.get(taskId);
  if (!list) {
    // Insertion order is the eviction order: the oldest turn's list is the least likely to still
    // have a page polling for it.
    if (downloads.size >= MAX_TRACKED_TURNS) {
      const oldest = downloads.keys().next();
      if (!oldest.done) downloads.delete(oldest.value);
    }
    downloads.set(taskId, [downloadId]);
    return;
  }
  if (list.includes(downloadId)) return;
  list.push(downloadId);
  if (list.length > MAX_DOWNLOADS_PER_TURN) list.shift();
}

export function getTurnDownloads(taskId: string): string[] {
  return downloads.get(taskId) ?? [];
}

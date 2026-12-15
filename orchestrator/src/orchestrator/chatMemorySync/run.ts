/**
 * @file orchestrator/src/orchestrator/chatMemorySync/run.ts
 * @stamp 2026-11-19
 * @architectural-role IO Wrapper — the chat memory sync's settings resolution, due-chat scan, per-chat pass and archive extraction
 * @description
 * docs/chat-memory.md's sync pipeline. Lives in core, not plugins/chat-memory (which contributes
 * only the LLM-facing recall/household-memory tools) — same reason
 * orchestrator/src/orchestrator/agentRoutineDispatch.ts does: it needs io/llm/callContext.ts's
 * runWithCallContext to satisfy principles.md §14's gate before ever calling llm.complete(),
 * and that module (like runTurn/ToolRegistry) is deliberately not in the plugin-facing exports map
 * (orchestrator/package.json) — a plugin may depend on @dibbler/orchestrator, never reach behind
 * its public seam.
 *
 * Same per-user roster-then-process shape as agentRoutineDispatch.ts's dispatch tick
 * (withSystemScope to list users, since chat_sessions is RLS-forced and there is no single-user
 * context to scan across all of them from), but "due" here means "this chat has more unsynced
 * messages, past its live window, than chat_memory_sync_every_pairs allows" rather than a
 * next_run_at timestamp.
 *
 * One sync pass, per chat, does everything in a single withUserScope transaction: chunk the
 * newly-archived messages (chunkChatTranscript.ts), summarize+embed each chunk
 * (classifyChatChunk.ts + the embeddings provider), distill the chat's "key ideas" digest
 * (distillChatMemory.ts) against its own existing entries, then write one new chat_sync_points row
 * plus the chat_chunks/chat_memory_entries rows tied to it. A mid-pipeline failure rolls the whole
 * transaction back — the previous sync point is untouched, and the next poll tick just retries
 * from there (self-healing, same "advance state, don't double-count" caution
 * agentRoutineDispatch.ts's own doc explains, just via ROLLBACK instead of an explicit ordering
 * trick). The embeddings call is the one exception: a deployment with no Voyage key archives the
 * chunk and its summary with a null vector rather than failing the whole pass, because embeddings
 * are an optional acceleration of recall, not the thing being archived.
 *
 * The connection this pipeline's calls run through, and each of the three prompts, are read live
 * every tick from io/orchestratorSettings.ts (chat_memory_profile/chat_memory_live_window_pairs/
 * chat_memory_sync_every_pairs/chat_memory_chunk_summary_prompt/chat_memory_distill_prompt/
 * chat_memory_memory_prompt) — a Settings-tab change takes effect on the very next tick,
 * no restart, mirroring server/httpServer.ts's own per-chat profile-override construction
 * (createLlmProviderForProfile + createGatedLlmProvider) for the "which connection" half.
 *
 * This module owns no timer: ./loop.ts starts the interval and calls runChatMemorySyncTick.
 *
 * A sync point whose anchor message is gone should be impossible — last_message_id cascades with
 * the message, and invalidateDerivedMemoryFrom removes every sync point a delete or truncate
 * invalidates. If one is still observed, the pass bails rather than re-archiving the chat; see
 * lastSyncedIdx below for why -1 cannot be reused to mean "start over".
 *
 * @api-declaration
 * runChatMemorySyncTick(deps) — one poll cycle, exported so verify scripts can drive it directly
 * archiveChatMemory(deps, userId, chatId, chatTitle) — the end-of-chat long-term-memory
 *   extraction, called by server/httpServer.ts's archive_chat route once chatSessions.ts's
 *   archiveChat has stamped archived_at
 * resolveSyncSettings / findDueChats / runOneChatSync — the internal steps the tick composes
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO, LLM IO)
 *     state_ownership: []
 *     external_io:     [Postgres, the LLM via the gated provider it builds, the embeddings provider]
 */

import { log } from '../../io/logger.js';
import { runWithCallContext } from '../../io/llm/callContext.js';
import { createLlmProviderForProfile } from '../../io/llm/index.js';
import { createGatedLlmProvider } from '../../io/llm/llmGate.js';
import type { LlmProvider } from '../../io/llm/types.js';
import { embedBatchesOrNull } from '../../io/embeddings/degrade.js';
import type { PostgresClient } from '../../io/postgres.js';
import { chunkChatTranscript, MESSAGES_PER_CHUNK, type ChatTranscriptMessage } from '../../io/chatMemory/chunkChatTranscript.js';
import { summarizeChatChunk } from '../../io/chatMemory/classifyChatChunk.js';
import { distillChatMemory, type ChatMemoryEntryDraft } from '../../io/chatMemory/distillChatMemory.js';
import { classifyWorkspaceMemory } from '../../io/chatMemory/classifyWorkspaceMemory.js';
import { DEFAULT_LIVE_WINDOW_PAIRS, DEFAULT_SYNC_EVERY_PAIRS, toPositiveInt } from './model.js';
import type { ChatMemorySyncDeps } from './types.js';

interface UserRow {
  user_id: string;
}

interface DueChatRow {
  chat_id: string;
}

interface SyncSettings {
  llm: LlmProvider;
  chunkSummaryPrompt: string | undefined;
  distillPrompt: string | undefined;
  workspaceMemoryPrompt: string | undefined;
  liveWindowMessages: number;
  syncEveryMessages: number;
}

async function resolveSyncSettings(deps: ChatMemorySyncDeps): Promise<SyncSettings> {
  const [mode, connectionId, legacyProfile, livePairsRaw, syncEveryPairsRaw, chunkSummaryPrompt, distillPrompt, workspaceMemoryPrompt] = await Promise.all([
    deps.settings.get('chat_memory_connection_mode'),
    deps.settings.get('chat_memory_connection_id'),
    deps.settings.get('chat_memory_profile'),
    deps.settings.get('chat_memory_live_window_pairs'),
    deps.settings.get('chat_memory_sync_every_pairs'),
    deps.settings.get('chat_memory_chunk_summary_prompt'),
    deps.settings.get('chat_memory_distill_prompt'),
    deps.settings.get('chat_memory_memory_prompt'),
  ]);

  let llm = deps.llm;
  const explicitId = mode === 'explicit' ? connectionId?.trim() : '';
  if (explicitId) {
    const connection = await deps.llmConnections.resolveById(explicitId);
    if (connection) {
      llm = createGatedLlmProvider(createLlmProviderForProfile(connection), deps.db, deps.settings);
    } else {
      log.error(`chat-memory sync: chat_memory_connection_id names unknown connection "${explicitId}" — falling back to the active connection`);
    }
  } else if (!mode && legacyProfile) {
    // An upgrade that has not yet written the new mode/id pair: resolve the old profile name once.
    const connection = await deps.llmConnections.resolveByName(legacyProfile.trim());
    if (connection) {
      llm = createGatedLlmProvider(createLlmProviderForProfile(connection), deps.db, deps.settings);
      await deps.settings.set('chat_memory_connection_mode', 'explicit');
      await deps.settings.set('chat_memory_connection_id', connection.connectionId);
    } else {
      log.error(`chat-memory sync: chat_memory_profile names unknown connection "${legacyProfile}" — falling back to the active connection`);
    }
  } else {
    // application-default: resolve the active row live so a Connections change applies on the next
    // tick, not only after a restart.
    const active = await deps.llmConnections.resolveActive();
    if (active) {
      llm = createGatedLlmProvider(createLlmProviderForProfile(active), deps.db, deps.settings);
    }
  }

  const livePairs = toPositiveInt(livePairsRaw, DEFAULT_LIVE_WINDOW_PAIRS);
  const syncEveryPairs = toPositiveInt(syncEveryPairsRaw, DEFAULT_SYNC_EVERY_PAIRS);

  return {
    llm,
    chunkSummaryPrompt: chunkSummaryPrompt || undefined,
    distillPrompt: distillPrompt || undefined,
    workspaceMemoryPrompt: workspaceMemoryPrompt || undefined,
    liveWindowMessages: livePairs * 2,
    syncEveryMessages: syncEveryPairs * 2,
  };
}

async function findDueChats(db: PostgresClient, userId: string, syncEveryMessages: number, liveWindowMessages: number): Promise<string[]> {
  return db.withUserScope(userId, async (session) => {
    // "Due" = unsynced messages (past the last sync point's anchor message, or all of them if
    // never synced) exceed the live window by at least a full sync-window's worth. This is a rough
    // candidate filter only — runOneChatSync's own JS-side slicing (message_id-tiebreak-aware,
    // matching io/chatSessions.ts's own ordering) is the authoritative source of what actually gets
    // archived, and simply no-ops if this filter ever over-selects a chat that isn't really due.
    // archived_at excludes an already-archived chat from ongoing rolling sync entirely — its
    // history is done changing.
    const rows = await session.query<DueChatRow>(
      `select cs.chat_id
       from chat_sessions cs
       left join chat_sync_points sp on sp.chat_id = cs.chat_id
         and sp.ordinal = (select max(ordinal) from chat_sync_points where chat_id = cs.chat_id)
       left join chat_messages anchor on anchor.message_id = sp.last_message_id
       where cs.archived_at is null
         and (
           select count(*) from chat_messages m
           where m.chat_id = cs.chat_id and (anchor.created_at is null or m.created_at > anchor.created_at)
         ) >= $1`,
      [syncEveryMessages + liveWindowMessages],
    );
    return rows.map((r) => r.chat_id);
  });
}

interface ExistingEntryRow {
  topic_key: string;
  content: string;
}

async function runOneChatSync(deps: ChatMemorySyncDeps, sync: SyncSettings, userId: string, chatId: string): Promise<void> {
  await runWithCallContext({ taskId: chatId, kind: 'system', userId }, () =>
    deps.db.withUserScope(userId, async (session) => {
      const allMessages = await session.query<{ message_id: string; role: 'user' | 'assistant'; content: string }>(
        'select message_id, role, content from chat_messages where chat_id = $1 order by created_at, message_id',
        [chatId],
      );

      const lastSynced = await session.query<{ last_message_id: string; ordinal: number }>(
        'select last_message_id, ordinal from chat_sync_points where chat_id = $1 order by ordinal desc limit 1',
        [chatId],
      );
      // Trap: findIndex returns -1 for two different situations, and only one of them means "start
      // from the beginning". With no sync point yet there is nothing archived, so -1 correctly
      // selects every message. With a sync point whose anchor message is gone, -1 would select
      // every message too — and the whole chat would be archived a second time, minting duplicate
      // chunks (unique per (chat_id, ordinal), so they insert rather than conflict) on top of the
      // ones the surviving sync point already produced. So the two cases are decided by
      // `lastSynced.length`, never by the index alone.
      const hasSyncPoint = lastSynced.length > 0;
      const lastSyncedIdx = hasSyncPoint
        ? allMessages.findIndex((m) => m.message_id === lastSynced[0]!.last_message_id)
        : -1;
      if (hasSyncPoint && lastSyncedIdx === -1) {
        // chat_sync_points.last_message_id references chat_messages on delete cascade and every
        // delete of a message at/after this anchor invalidates the sync point itself
        // (io/chatMessageVariants.ts's invalidateDerivedMemoryFrom, called by every message
        // delete/truncate), so a sync point whose anchor is gone should not exist. When it does,
        // our position in the chat is unknown and re-archiving from zero would duplicate derived
        // state. Skip this pass and log it loudly (§11) instead of guessing. This chat stays
        // unsynced until that ghost row is removed — an operator-visible stall, not silent
        // duplication — while every other chat keeps syncing normally. Clamping to the oldest
        // surviving sync point is not a substitute: it would re-derive everything the sync points
        // between that one and the missing anchor already produced.
        log.error('chat-memory sync: newest sync point names a missing anchor message; skipping this pass rather than re-archiving from zero', {
          chatId,
          syncOrdinal: lastSynced[0]!.ordinal,
          missingMessageId: lastSynced[0]!.last_message_id,
        });
        return;
      }
      const unsynced = allMessages.slice(lastSyncedIdx + 1);

      const eligibleCount = unsynced.length - sync.liveWindowMessages;
      const toArchiveCount = eligibleCount - (eligibleCount % MESSAGES_PER_CHUNK);
      if (toArchiveCount < MESSAGES_PER_CHUNK) {
        log.info('chat-memory sync: nothing eligible to archive yet, skipping', { chatId, unsynced: unsynced.length });
        return;
      }
      const toArchive: ChatTranscriptMessage[] = unsynced.slice(0, toArchiveCount).map((m) => ({
        messageId: m.message_id,
        role: m.role,
        content: m.content,
      }));

      const [existingChunkCount] = await session.query<{ n: string }>(
        'select count(*)::text as n from chat_chunks where chat_id = $1',
        [chatId],
      );
      const startOrdinal = Number(existingChunkCount?.n ?? '0');
      const chunks = chunkChatTranscript(toArchive, startOrdinal);

      const summaries = await Promise.all(chunks.map((c) => summarizeChatChunk(sync.llm, c.content, sync.chunkSummaryPrompt)));
      // No active embedding space is a supported state (docs/modularity.md §1). Archive the chunk
      // text and its summary anyway, write no embeddings rows, and let recall fall back to text;
      // only the configuration case degrades. A provider 5xx or timeout still throws, so this
      // transaction rolls back and the next tick retries with vectors intact.
      const embedded = await embedBatchesOrNull(deps.embeddings, chunks.map((c) => c.content));
      if (embedded.reason) {
        log.warn('chat-memory sync: embeddings are not configured; archiving chunks without vectors', {
          chatId,
          err: embedded.reason,
        });
      }

      const nextOrdinal = (lastSynced[0]?.ordinal ?? -1) + 1;
      const [syncPoint] = await session.query<{ sync_id: string }>(
        `insert into chat_sync_points (chat_id, user_id, ordinal, last_message_id) values ($1, $2, $3, $4)
         returning sync_id`,
        [chatId, userId, nextOrdinal, toArchive[toArchive.length - 1]!.messageId],
      );
      const syncId = syncPoint!.sync_id;

      for (const [i, chunk] of chunks.entries()) {
        const [inserted] = await session.query<{ chunk_id: string }>(
          `insert into chat_chunks (chat_id, sync_id, user_id, ordinal, content, summary)
           values ($1, $2, $3, $4, $5, $6)
           returning chunk_id`,
          [chatId, syncId, userId, chunk.ordinal, chunk.content, summaries[i]],
        );
        if (embedded.batches) {
          // writeVectors is per SUBJECT: its ON CONFLICT key is
          // (subject_kind, subject_id, space_id), so one chunk may carry exactly one vector per
          // space. embedDocuments returned one vector per chunk, in chunk order — passing the
          // whole batch set for every chunk wrote N rows sharing one conflict key in a single
          // statement, which Postgres rejects as 21000 ("ON CONFLICT DO UPDATE command cannot
          // affect row a second time"). Slice out this chunk's own vector from each space's batch.
          const vectors = embedded.batches.map((batch) => {
            const vector = batch.vectors[i];
            if (!vector) {
              throw new Error(
                `chat-memory sync: embedding space ${batch.spaceId} returned ${batch.vectors.length} vector(s) for ${chunks.length} chunk(s)`,
              );
            }
            return { spaceId: batch.spaceId, vectors: [vector] };
          });
          await deps.embeddings.writeVectors(session, userId, 'chat_chunk', inserted!.chunk_id, vectors);
        }
      }

      const existingEntries = await session.query<ExistingEntryRow>(
        'select topic_key, content from chat_memory_entries where chat_id = $1',
        [chatId],
      );
      const drafts: ChatMemoryEntryDraft[] = existingEntries.map((e) => ({ topicKey: e.topic_key, content: e.content }));
      const updates = await distillChatMemory(sync.llm, drafts, summaries, sync.distillPrompt);

      for (const entry of updates) {
        await session.query(
          `insert into chat_memory_entries (chat_id, sync_id, user_id, topic_key, content)
           values ($1, $2, $3, $4, $5)
           on conflict (chat_id, topic_key) do update set
             sync_id = excluded.sync_id, content = excluded.content, updated_at = now()`,
          [chatId, syncId, userId, entry.topicKey, entry.content],
        );
      }

      log.info('chat-memory sync: synced chat', { chatId, chunksAdded: chunks.length, entriesUpdated: updates.length });
    }),
  );
}

export async function runChatMemorySyncTick(deps: ChatMemorySyncDeps): Promise<void> {
  const sync = await resolveSyncSettings(deps);
  const users = await deps.db.withSystemScope((session) => session.query<UserRow>('select user_id from users'));
  for (const { user_id: userId } of users) {
    const due = await findDueChats(deps.db, userId, sync.syncEveryMessages, sync.liveWindowMessages);
    for (const chatId of due) {
      try {
        await runOneChatSync(deps, sync, userId, chatId);
      } catch (err) {
        log.error('chat-memory sync: sync failed for one chat, will retry next tick', { chatId, err });
      }
    }
  }
}

/**
 * The end-of-chat long-term-memory extraction — one judgment call over the whole chat's digest,
 * triggered by server/httpServer.ts's archive_chat route immediately after chatSessions.ts's
 * archiveChat stamps archived_at. Not part of the rolling poll tick above: this fires exactly
 * once, on an explicit signal, never inferred from idle time (principles.md §3).
 */
export async function archiveChatMemory(deps: ChatMemorySyncDeps, userId: string, chatId: string, chatTitle: string): Promise<void> {
  const sync = await resolveSyncSettings(deps);
  await runWithCallContext({ taskId: chatId, kind: 'system', userId }, () =>
    deps.db.withUserScope(userId, async (session) => {
      const entries = await session.query<ExistingEntryRow>(
        'select topic_key, content from chat_memory_entries where chat_id = $1 order by updated_at',
        [chatId],
      );
      const tail = await session.query<{ role: 'user' | 'assistant'; content: string }>(
        'select role, content from chat_messages where chat_id = $1 order by created_at desc, message_id desc limit 20',
        [chatId],
      );
      const digest = [
        `Chat: ${chatTitle}`,
        entries.length ? `Key ideas:\n${entries.map((e) => `- ${e.content}`).join('\n')}` : 'Key ideas: (none recorded)',
        `Most recent messages (newest first):\n${tail.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n')}`,
      ].join('\n\n');

      const memories = await classifyWorkspaceMemory(sync.llm, digest, sync.workspaceMemoryPrompt);
      for (const content of memories) {
        await session.query(
          `insert into workspace_memory (user_id, source_chat_id, content, source) values ($1, $2, $3, 'inferred')`,
          [userId, chatId, content],
        );
      }
      log.info('chat-memory archive: extracted long-term memories', { chatId, count: memories.length });
    }),
  );
}

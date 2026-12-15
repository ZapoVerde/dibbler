// Proves io/chatSessions.ts's CRUD/search/append logic against a fake in-memory pool (no real
// Postgres), mirroring verify-provider-credentials.mjs's style, plus toolRegistry.ts's
// filterToolRegistry wrapper.

import { randomUUID } from 'node:crypto';
import { createPostgresClient } from '../dist/io/postgres.js';
import { createChatSessionStore } from '../dist/io/chatSessions.js';
import { createToolRegistry, filterToolRegistry } from '../dist/orchestrator/toolRegistry.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- Fake pool: in-memory chat_sessions / chat_messages / folders tables ---
function createFakePool() {
  const sessions = new Map(); // chat_id -> row
  const messages = []; // {message_id, chat_id, user_id, role, content, reasoning, used_tools, active_swipe_id, created_at}
  const swipes = []; // {swipe_id, message_id, user_id, content, reasoning, used_tools, created_at}
  const syncPoints = []; // {sync_id, chat_id, user_id, ordinal, last_message_id}
  const thumbnails = []; // {thumbnail_id, message_id, chat_id, user_id, ordinal, mime_type, bytes, created_at, expires_at}
  const images = []; // {image_id, message_id, chat_id, user_id, ordinal, mime_type, sha256, file_path, byte_size, vision_image_id, created_at, expires_at}
  const folders = new Map(); // folder_id -> row
  const defaultPromptStacks = new Map(); // user_id -> prompt_stack_id (simulates users.default_prompt_stack_id)
  // Mirrors `users` (the one table with no RLS of its own) for pruneExpiredThumbnails' user sweep.
  const users = new Set([
    '11111111-1111-1111-1111-111111111111',
    '22222222-2222-2222-2222-222222222222',
  ]);
  // Every statement's text, in issue order. Only read by assertions that care about ordering —
  // in particular that derived-memory invalidation runs before the message row it is derived from
  // is deleted (invalidateDerivedMemoryFrom locates the row by selecting it).
  const queryLog = [];
  let clock = 1000;
  const now = () => new Date((clock += 1000)).toISOString();

  return {
    sessions,
    messages,
    swipes,
    syncPoints,
    thumbnails,
    images,
    folders,
    defaultPromptStacks,
    queryLog,
    async connect() {
      let scopedUserId;
      return {
        async query(sql, params = []) {
          queryLog.push(sql);
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) {
            scopedUserId = params[0];
            return { rows: [] };
          }

          // chat_sessions
          if (sql.includes('insert into chat_sessions')) {
            // createChat($1..$3) vs forkChat($1..$7, carrying the parent's params/tool allow-list,
            // prompt stack, and provenance columns).
            const forked = params.length === 7;
            const [userId, title, folderId] = params;
            const row = {
              chat_id: randomUUID(),
              user_id: userId,
              title: title ?? 'New chat',
              folder_id: forked ? null : folderId,
              params: forked ? JSON.parse(params[2]) : {},
              tool_names: forked ? params[3] : null,
              prompt_stack_id: forked ? params[4] : (defaultPromptStacks.get(userId) ?? null),
              canvas_note_id: null,
              parent_chat_id: forked ? params[5] : null,
              fork_message_id: forked ? params[6] : null,
              archived_at: null,
              created_at: now(),
              updated_at: now(),
            };
            sessions.set(row.chat_id, row);
            return { rows: [row] };
          }
          if (sql.includes('select chat_id, title, folder_id, updated_at from chat_sessions')) {
            let rows = [...sessions.values()].filter((s) => s.user_id === scopedUserId);
            if (sql.includes('title ilike')) {
              const q = params[0].replaceAll('%', '').toLowerCase();
              rows = rows.filter(
                (s) =>
                  s.title.toLowerCase().includes(q) ||
                  messages.some((m) => m.chat_id === s.chat_id && m.content.toLowerCase().includes(q)),
              );
            }
            if (sql.includes('folder_id = $')) {
              const folderId = params[params.length - 1];
              rows = rows.filter((s) => s.folder_id === folderId);
            }
            rows = [...rows].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
            return { rows };
          }
          if (sql.includes('delete from chat_sessions')) {
            const row = sessions.get(params[0]);
            if (!row || row.user_id !== scopedUserId) return { rows: [] };
            sessions.delete(params[0]);
            const removedMessageIds = new Set(
              messages.filter((m) => m.chat_id === params[0]).map((m) => m.message_id),
            );
            for (let i = messages.length - 1; i >= 0; i--) {
              if (messages[i].chat_id === params[0]) messages.splice(i, 1);
            }
            for (let i = swipes.length - 1; i >= 0; i--) {
              if (removedMessageIds.has(swipes[i].message_id)) swipes.splice(i, 1);
            }
            for (let i = syncPoints.length - 1; i >= 0; i--) {
              if (syncPoints[i].chat_id === params[0]) syncPoints.splice(i, 1);
            }
            return { rows: [{ chat_id: params[0] }] };
          }
          if (sql.includes('from chat_sessions where chat_id')) {
            const row = sessions.get(params[0]);
            return { rows: row && row.user_id === scopedUserId ? [row] : [] };
          }
          if (sql.startsWith('update chat_sessions set')) {
            const row = sessions.get(params[0]);
            if (!row || row.user_id !== scopedUserId) return { rows: [] };
            row.updated_at = now();
            // Positional mapping mirrors the SET clause construction order in chatSessions.ts.
            const setParts = sql.slice(sql.indexOf('set ') + 4, sql.includes('where') ? sql.indexOf(' where') : undefined);
            let idx = 1;
            if (setParts.includes('title =')) row.title = params[idx++];
            if (setParts.includes('folder_id =')) row.folder_id = params[idx++];
            if (setParts.includes('params =')) row.params = JSON.parse(params[idx++]);
            if (setParts.includes('tool_names =')) row.tool_names = params[idx++];
            if (setParts.includes('prompt_stack_id =')) row.prompt_stack_id = params[idx++];
            if (setParts.includes('canvas_note_id =')) row.canvas_note_id = params[idx++];
            return { rows: sql.includes('returning') ? [row] : [] };
          }
          // chat_messages
          if (sql.includes('insert into chat_messages')) {
            // appendMessages($1..$6, used_tools at $6, created_at from clock_timestamp()) vs
            // forkChat($1..$7, used_tools at $6, the parent's created_at preserved at $7).
            const forked = params.length === 7;
            const [chatId, userId, role, content] = params;
            const row = {
              message_id: randomUUID(),
              chat_id: chatId,
              user_id: userId,
              role,
              content,
              reasoning: params[4] ?? null,
              used_tools: params[5] === true,
              // New rows are canonical: no variant has been minted for them yet, so the real
              // column's null default is what appendMessages/forkChat rely on.
              active_swipe_id: null,
              created_at: forked ? params[6] : now(),
            };
            messages.push(row);
            // appendMessages now returns the id so thumbnails can be keyed to it.
            return { rows: [{ message_id: row.message_id }] };
          }
          // chat_messages: the variant write path (io/chatMessageVariants.ts). Both branches are
          // checked before the generic chat_messages read at the bottom, whose includes() would
          // also match them.
          if (sql.startsWith('update chat_messages set content')) {
            const [messageId, content, reasoning, usedTools, activeSwipeId] = params;
            const row = messages.find((m) => m.message_id === messageId && m.user_id === scopedUserId);
            if (!row) return { rows: [] };
            row.content = content;
            row.reasoning = reasoning;
            row.used_tools = usedTools;
            row.active_swipe_id = activeSwipeId;
            return { rows: [row] };
          }
          if (sql.includes('from chat_messages') && sql.includes('for update')) {
            const row = messages.find(
              (m) => m.message_id === params[0] && m.chat_id === params[1] && m.user_id === scopedUserId,
            );
            return { rows: row ? [row] : [] };
          }
          // chat_message_swipes
          if (sql.includes('insert into chat_message_swipes')) {
            // One insert shape for both the stashed original and the new variant:
            // (message_id, user_id, content, reasoning, used_tools), created_at from clock_timestamp().
            const [messageId, userId, content, reasoning, usedTools] = params;
            const row = {
              swipe_id: randomUUID(),
              message_id: messageId,
              user_id: userId,
              content,
              reasoning: reasoning ?? null,
              used_tools: usedTools === true,
              // The logical clock advances per statement, so the stashed original really does
              // sort before the variant appended after it — the ordering property the real
              // table gets from clock_timestamp() rather than transaction-frozen now().
              created_at: now(),
            };
            swipes.push(row);
            return { rows: [{ swipe_id: row.swipe_id }] };
          }
          if (sql.startsWith('select swipe_id, message_id from chat_message_swipes')) {
            const rows = swipes
              .filter((s) => s.user_id === scopedUserId && params[0].includes(s.message_id))
              .sort(
                (a, b) =>
                  a.message_id.localeCompare(b.message_id) ||
                  a.created_at.localeCompare(b.created_at) ||
                  a.swipe_id.localeCompare(b.swipe_id),
              );
            return { rows };
          }
          if (sql.startsWith('select swipe_id, message_id, content, reasoning, used_tools from chat_message_swipes')) {
            const rows = swipes
              .filter((s) => s.user_id === scopedUserId && s.message_id === params[0])
              .sort(
                (a, b) =>
                  a.created_at.localeCompare(b.created_at) || a.swipe_id.localeCompare(b.swipe_id),
              );
            return { rows };
          }
          // chat_message_images — rows only; bytes live on disk and this fake pool has no store.
          // The fork path is the only reader the CRUD verifier exercises today.
          if (sql.includes('insert into chat_message_images')) {
            const [messageId, chatId, userId, ordinal, mimeType, sha256, filePath, byteSize, visionImageId] = params;
            images.push({
              image_id: randomUUID(),
              message_id: messageId,
              chat_id: chatId,
              user_id: userId,
              ordinal,
              mime_type: mimeType,
              sha256,
              file_path: filePath,
              byte_size: byteSize,
              vision_image_id: visionImageId ?? null,
              created_at: now(),
              expires_at: params[10] ?? new Date(new Date(now()).getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
            });
            return { rows: [] };
          }
          if (sql.includes('from chat_message_images') && sql.includes('message_id = any')) {
            const rows = images.filter(
              (i) => i.chat_id === params[0] && i.user_id === scopedUserId && params[1].includes(i.message_id),
            );
            return { rows };
          }
          if (sql.includes('from chat_message_images')) {
            const rows = images
              .filter((i) => i.chat_id === params[0] && i.user_id === scopedUserId && i.expires_at > now())
              .sort((a, b) => a.message_id.localeCompare(b.message_id) || a.ordinal - b.ordinal);
            return { rows };
          }
          // chat_message_thumbnails
          if (sql.includes('insert into chat_message_thumbnails')) {
            const [messageId, chatId, userId, ordinal, mimeType, bytes] = params;
            thumbnails.push({
              thumbnail_id: randomUUID(),
              message_id: messageId,
              chat_id: chatId,
              user_id: userId,
              ordinal,
              mime_type: mimeType,
              bytes,
              created_at: now(),
              // The real column default is `now() + interval '30 days'`; the fork-copy insert
              // passes explicit values (params 7/8) and is emulated the same way.
              expires_at: params[7] ?? new Date(new Date(now()).getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
            });
            return { rows: [] };
          }
          // Checked before the read branches below: 'delete from chat_message_thumbnails ...'
          // also contains 'from chat_message_thumbnails', the same substring trap the messages
          // branches above call out.
          if (sql.startsWith('delete from chat_message_thumbnails where expires_at')) {
            const expiredAt = now();
            const expired = thumbnails.filter((t) => t.user_id === scopedUserId && t.expires_at <= expiredAt);
            for (const t of expired) thumbnails.splice(thumbnails.indexOf(t), 1);
            return { rows: expired.map((t) => ({ thumbnail_id: t.thumbnail_id })) };
          }
          if (sql.includes('from chat_message_thumbnails') && sql.includes('message_id = any')) {
            const rows = thumbnails.filter(
              (t) =>
                t.chat_id === params[0] && t.user_id === scopedUserId && params[1].includes(t.message_id),
            );
            return { rows };
          }
          if (sql.includes('from chat_message_thumbnails')) {
            const rows = thumbnails
              .filter((t) => t.chat_id === params[0] && t.user_id === scopedUserId && t.expires_at > now())
              .sort((a, b) => a.message_id.localeCompare(b.message_id) || a.ordinal - b.ordinal);
            return { rows };
          }
          if (sql === 'select user_id from users') {
            return { rows: [...users].map((user_id) => ({ user_id })) };
          }
          // Anchored with startsWith, checked before the generic select-all branch below —
          // 'delete from chat_messages where chat_id' is itself a substring match for the old
          // (unanchored) select query's includes() check, the exact class of bug this file's
          // history already hit once with folders/chat_sessions.
          if (sql.startsWith('delete from chat_messages where message_id')) {
            const idx = messages.findIndex(
              (m) => m.message_id === params[0] && m.chat_id === params[1] && m.user_id === scopedUserId,
            );
            if (idx === -1) return { rows: [] };
            const [deleted] = messages.splice(idx, 1);
            for (let i = swipes.length - 1; i >= 0; i--) {
              if (swipes[i].message_id === deleted.message_id) swipes.splice(i, 1);
            }
            for (let i = syncPoints.length - 1; i >= 0; i--) {
              if (syncPoints[i].last_message_id === deleted.message_id) syncPoints.splice(i, 1);
            }
            return { rows: [{ message_id: deleted.message_id }] };
          }
          if (sql.startsWith('delete from chat_messages where chat_id')) {
            const [chatId, messageId] = params;
            const target = messages.find(
              (m) => m.message_id === messageId && m.chat_id === chatId && m.user_id === scopedUserId,
            );
            if (!target) return { rows: [] };
            const toDelete = messages.filter(
              (m) => m.chat_id === chatId && m.user_id === scopedUserId && m.created_at >= target.created_at,
            );
            for (const m of toDelete) {
              const idx = messages.indexOf(m);
              messages.splice(idx, 1);
              // Emulate the real FK cascades: swipe rows and sync points whose restore point was
              // this message go away with it.
              for (let i = swipes.length - 1; i >= 0; i--) {
                if (swipes[i].message_id === m.message_id) swipes.splice(i, 1);
              }
              for (let i = syncPoints.length - 1; i >= 0; i--) {
                if (syncPoints[i].last_message_id === m.message_id) syncPoints.splice(i, 1);
              }
            }
            return { rows: toDelete.map((m) => ({ message_id: m.message_id })) };
          }
          if (sql.includes('from chat_messages where chat_id')) {
            const rows = messages
              .filter((m) => m.chat_id === params[0] && m.user_id === scopedUserId)
              .sort((a, b) => a.created_at.localeCompare(b.created_at));
            return { rows };
          }

          // chat_sync_points — forkChat asks which sync points' restore points were copied;
          // io/chatMessageVariants.ts's invalidation deletes those at/after an edited message.
          if (sql.startsWith('delete from chat_sync_points')) {
            const [chatId, messageId] = params;
            const target = messages.find(
              (m) => m.message_id === messageId && m.chat_id === chatId && m.user_id === scopedUserId,
            );
            if (!target) return { rows: [] };
            const removed = syncPoints.filter((sp) => {
              if (sp.chat_id !== chatId || sp.user_id !== scopedUserId) return false;
              const restore = messages.find((m) => m.message_id === sp.last_message_id);
              if (!restore) return true; // would already have cascaded with its message
              return (
                restore.created_at > target.created_at ||
                (restore.created_at === target.created_at && restore.message_id >= target.message_id)
              );
            });
            for (const sp of removed) syncPoints.splice(syncPoints.indexOf(sp), 1);
            return { rows: removed.map((sp) => ({ sync_id: sp.sync_id })) };
          }
          if (sql.includes('select sync_id, ordinal, last_message_id from chat_sync_points')) {
            const rows = syncPoints
              .filter((sp) => sp.chat_id === params[0] && sp.user_id === scopedUserId)
              .sort((a, b) => a.ordinal - b.ordinal);
            return { rows };
          }

          // folders
          if (sql.includes('insert into folders')) {
            const [userId, name, parentId] = params;
            const row = { folder_id: randomUUID(), user_id: userId, name, parent_id: parentId, created_at: now() };
            folders.set(row.folder_id, row);
            return { rows: [row] };
          }
          if (sql.startsWith('delete from folders')) {
            const row = folders.get(params[0]);
            if (!row || row.user_id !== scopedUserId) return { rows: [] };
            folders.delete(params[0]);
            // emulate on delete set null for chats
            for (const s of sessions.values()) {
              if (s.folder_id === params[0]) s.folder_id = null;
            }
            return { rows: [{ folder_id: params[0] }] };
          }
          if (sql.startsWith('update folders set')) {
            const row = folders.get(params[0]);
            if (!row || row.user_id !== scopedUserId) return { rows: [] };
            let idx = 1;
            if (sql.includes('name =')) row.name = params[idx++];
            if (sql.includes('parent_id =')) row.parent_id = params[idx++];
            return { rows: [row] };
          }
          if (sql.startsWith('select folder_id, name, parent_id from folders where folder_id')) {
            const row = folders.get(params[0]);
            return { rows: row && row.user_id === scopedUserId ? [row] : [] };
          }
          if (sql.includes('select folder_id, name, parent_id from folders')) {
            const rows = [...folders.values()]
              .filter((f) => f.user_id === scopedUserId)
              .sort((a, b) => a.name.localeCompare(b.name));
            return { rows };
          }

          // Deleting a chat removes its chunks' vectors before the session row (sessions.ts).
          // The fake has no embeddings table; the assertion here is that the statement is issued
          // with the chat id, not that rows move.
          if (sql.startsWith('delete from embeddings')) {
            return { rows: [] };
          }

          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

const USER_A = '11111111-1111-1111-1111-111111111111';
const USER_B = '22222222-2222-2222-2222-222222222222';

const pool = createFakePool();
const db = createPostgresClient(pool);
const store = createChatSessionStore(db);

// --- create / list / get round trip ---
const created = await store.createChat(USER_A, { title: 'Groceries planning' });
assert(created.chatId.length > 0, 'createChat returns a session with an id');
assert(created.title === 'Groceries planning', 'createChat honors the given title');
assert(created.toolNames === null, 'a new chat allows all tools (toolNames null)');

const defaultTitled = await store.createChat(USER_A);
assert(defaultTitled.title === 'New chat', 'createChat defaults the title');

{
  const list = await store.listChats(USER_A);
  assert(list.length === 2, 'listChats returns both chats');
}
{
  const list = await store.listChats(USER_B);
  assert(list.length === 0, 'another user sees no chats (RLS scoping via the session user)');
}

// --- appendMessages + getChat ---
await store.appendMessages(USER_A, created.chatId, [
  { role: 'user', content: 'what is on the shopping list?' },
  { role: 'assistant', content: 'You have carrots and milk pending.' },
]);
{
  const detail = await store.getChat(USER_A, created.chatId);
  assert(detail !== undefined, 'getChat finds the session');
  assert(detail.messages.length === 2, 'both appended messages come back');
  assert(detail.messages[0].role === 'user' && detail.messages[1].role === 'assistant', 'messages keep their order');
}
{
  const detail = await store.getChat(USER_B, created.chatId);
  assert(detail === undefined, "another user's getChat can't see the session");
}

// --- appendMessages bumps updated_at so the chat sorts to the top ---
{
  await store.appendMessages(USER_A, defaultTitled.chatId, [{ role: 'user', content: 'newer activity' }]);
  const list = await store.listChats(USER_A);
  assert(list[0].chatId === defaultTitled.chatId, 'the most recently active chat sorts first');
}

// --- search hits title and message content ---
{
  const byTitle = await store.listChats(USER_A, { search: 'groceries' });
  assert(byTitle.length === 1 && byTitle[0].chatId === created.chatId, 'search matches a chat title');
  const byContent = await store.listChats(USER_A, { search: 'carrots' });
  assert(byContent.length === 1 && byContent[0].chatId === created.chatId, "search matches a message's content");
  const noHit = await store.listChats(USER_A, { search: 'zebra' });
  assert(noHit.length === 0, 'search with no match returns nothing');
}

// --- updateChat: params + toolNames round trip ---
{
  const updated = await store.updateChat(USER_A, created.chatId, {
    params: { system: 'Answer tersely.', temperature: 0.2, max_tokens: 500 },
    toolNames: ['get_list_items'],
  });
  assert(updated.params.system === 'Answer tersely.', 'params.system round-trips');
  assert(updated.params.temperature === 0.2, 'params.temperature round-trips');
  assert(updated.toolNames.length === 1 && updated.toolNames[0] === 'get_list_items', 'toolNames round-trips');
}

// --- prompt stacks: per-chat selection round-trips, and a user default seeds new chats ---
{
  const selected = await store.updateChat(USER_A, created.chatId, { promptStackId: 'stack-a' });
  assert(selected.promptStackId === 'stack-a', 'promptStackId round-trips through updateChat');
  const clearedStack = await store.updateChat(USER_A, created.chatId, { promptStackId: null });
  assert(clearedStack.promptStackId === null, 'promptStackId can be explicitly cleared back to null');

  pool.defaultPromptStacks.set(USER_A, 'stack-default');
  const seeded = await store.createChat(USER_A, { title: 'Seeded stack' });
  assert(seeded.promptStackId === 'stack-default', "a new chat inherits the user's default prompt stack");
  pool.defaultPromptStacks.delete(USER_A);
}

// --- updateChat: canvasNoteId (Canvas) round trip ---
{
  assert(created.canvasNoteId === null, 'a new chat starts with no canvas focus');
  const focused = await store.updateChat(USER_A, created.chatId, { canvasNoteId: 'note-123' });
  assert(focused.canvasNoteId === 'note-123', 'canvasNoteId round-trips through updateChat');

  const untouched = await store.updateChat(USER_A, created.chatId, { title: 'Groceries planning (renamed)' });
  assert(untouched.canvasNoteId === 'note-123', 'a patch that omits canvasNoteId leaves the existing focus alone');

  const cleared = await store.updateChat(USER_A, created.chatId, { canvasNoteId: null });
  assert(cleared.canvasNoteId === null, 'canvasNoteId can be explicitly cleared back to null');
}

// --- folders ---
const folder = await store.createFolder(USER_A, { name: 'Meal planning' });
assert(folder.name === 'Meal planning', 'createFolder returns the folder');
{
  await store.updateChat(USER_A, created.chatId, { folderId: folder.folderId });
  const inFolder = await store.listChats(USER_A, { folderId: folder.folderId });
  assert(inFolder.length === 1 && inFolder[0].chatId === created.chatId, 'a chat can be filed into a folder');
}
{
  const folderList = await store.listFolders(USER_A);
  assert(folderList.length === 1, 'listFolders returns the folder');
  const otherUserFolders = await store.listFolders(USER_B);
  assert(otherUserFolders.length === 0, "another user sees no folders");
}
{
  await store.deleteFolder(USER_A, folder.folderId);
  const detail = await store.getChat(USER_A, created.chatId);
  assert(detail.session.folderId === null, 'deleting a folder releases its chats to no-folder');
}

// --- deleteMessage / truncateMessagesFrom (edit/rerun's shared primitive) ---
{
  const chat = await store.createChat(USER_A, { title: 'Delete/truncate scratch' });
  await store.appendMessages(USER_A, chat.chatId, [
    { role: 'user', content: 'U1' },
    { role: 'assistant', content: 'A1' },
  ]);
  await store.appendMessages(USER_A, chat.chatId, [
    { role: 'user', content: 'U2' },
    { role: 'assistant', content: 'A2' },
  ]);
  const before = await store.getChat(USER_A, chat.chatId);
  const [u1, a1, u2, a2] = before.messages;

  const otherUserDeleted = await store.deleteMessage(USER_B, chat.chatId, a1.messageId);
  assert(otherUserDeleted === false, "another user can't delete a message in someone else's chat (RLS scoping)");

  const deletedMissing = await store.deleteMessage(USER_A, chat.chatId, 'no-such-message-id');
  assert(deletedMissing === false, 'deleting a missing message reports false, does not throw');

  const deletedA1 = await store.deleteMessage(USER_A, chat.chatId, a1.messageId);
  assert(deletedA1 === true, 'deleteMessage reports success');
  const afterDelete = await store.getChat(USER_A, chat.chatId);
  assert(
    afterDelete.messages.length === 3 && afterDelete.messages.every((m) => m.messageId !== a1.messageId),
    'exactly the one targeted message is gone, everything else (including messages after it) survives',
  );
  assert(
    afterDelete.messages.map((m) => m.content).join(',') === 'U1,U2,A2',
    'a standalone delete does not touch message order or any other message',
  );

  const otherUserTruncated = await store.truncateMessagesFrom(USER_B, chat.chatId, u2.messageId);
  assert(otherUserTruncated === false, "another user can't truncate someone else's chat (RLS scoping)");

  const truncatedMissing = await store.truncateMessagesFrom(USER_A, chat.chatId, 'no-such-message-id');
  assert(truncatedMissing === false, 'truncating from a missing message reports false, does not throw');

  const truncated = await store.truncateMessagesFrom(USER_A, chat.chatId, u2.messageId);
  assert(truncated === true, 'truncateMessagesFrom reports success');
  const afterTruncate = await store.getChat(USER_A, chat.chatId);
  assert(
    afterTruncate.messages.length === 1 && afterTruncate.messages[0].messageId === u1.messageId,
    'truncating from U2 removes U2 and everything chronologically after it (A2), leaving only U1',
  );
}

// --- delete/truncate invalidate derived memory, before the row they key it off is gone ---
// invalidateDerivedMemoryFrom resolves the target's (created_at, message_id) by selecting the
// chat_messages row, so after the delete it would match nothing. The order assertion below is the
// one that cannot be inferred from the surviving rows: the real FK cascade would also remove a
// sync point anchored on a deleted message, and look identical with the calls swapped.
{
  const statementsAfter = (mark) => {
    const issued = pool.queryLog.slice(mark);
    const indexOfStatement = (predicate) => issued.findIndex(predicate);
    return {
      invalidation: indexOfStatement((sql) => sql.startsWith('delete from chat_sync_points')),
      messageDelete: indexOfStatement((sql) => sql.startsWith('delete from chat_messages')),
    };
  };

  const orderChat = await store.createChat(USER_A, { title: 'Delete order scratch' });
  await store.appendMessages(USER_A, orderChat.chatId, [
    { role: 'user', content: 'O1' },
    { role: 'assistant', content: 'O2' },
  ]);
  await store.appendMessages(USER_A, orderChat.chatId, [
    { role: 'user', content: 'O3' },
    { role: 'assistant', content: 'O4' },
  ]);
  const orderMessages = (await store.getChat(USER_A, orderChat.chatId)).messages;

  pool.syncPoints.push(
    {
      sync_id: randomUUID(),
      chat_id: orderChat.chatId,
      user_id: USER_A,
      ordinal: 0,
      last_message_id: orderMessages[1].messageId,
    },
    {
      sync_id: randomUUID(),
      chat_id: orderChat.chatId,
      user_id: USER_A,
      ordinal: 1,
      last_message_id: orderMessages[3].messageId,
    },
  );

  let mark = pool.queryLog.length;
  await store.deleteMessage(USER_A, orderChat.chatId, orderMessages[0].messageId);
  const deleteOrder = statementsAfter(mark);
  assert(deleteOrder.invalidation !== -1, 'deleting a message issues the chat_sync_points invalidation delete');
  assert(
    deleteOrder.invalidation !== -1 &&
      deleteOrder.messageDelete !== -1 &&
      deleteOrder.invalidation < deleteOrder.messageDelete,
    'that invalidation runs BEFORE the chat_messages delete (it cannot resolve the row afterwards)',
  );
  assert(
    pool.syncPoints.filter((sp) => sp.chat_id === orderChat.chatId).length === 0,
    'deleting a message removes derived memory anchored at or after it, not only at the deleted row',
  );

  const truncateOrderChat = await store.createChat(USER_A, { title: 'Truncate order scratch' });
  await store.appendMessages(USER_A, truncateOrderChat.chatId, [
    { role: 'user', content: 'Q1' },
    { role: 'assistant', content: 'Q2' },
  ]);
  await store.appendMessages(USER_A, truncateOrderChat.chatId, [
    { role: 'user', content: 'Q3' },
    { role: 'assistant', content: 'Q4' },
  ]);
  const truncateOrderMessages = (await store.getChat(USER_A, truncateOrderChat.chatId)).messages;
  pool.syncPoints.push(
    {
      sync_id: randomUUID(),
      chat_id: truncateOrderChat.chatId,
      user_id: USER_A,
      ordinal: 0,
      last_message_id: truncateOrderMessages[1].messageId,
    },
    {
      sync_id: randomUUID(),
      chat_id: truncateOrderChat.chatId,
      user_id: USER_A,
      ordinal: 1,
      last_message_id: truncateOrderMessages[3].messageId,
    },
  );

  mark = pool.queryLog.length;
  await store.truncateMessagesFrom(USER_A, truncateOrderChat.chatId, truncateOrderMessages[2].messageId);
  const truncateOrder = statementsAfter(mark);
  assert(truncateOrder.invalidation !== -1, 'truncating issues the chat_sync_points invalidation delete');
  assert(
    truncateOrder.invalidation !== -1 &&
      truncateOrder.messageDelete !== -1 &&
      truncateOrder.invalidation < truncateOrder.messageDelete,
    'that invalidation runs BEFORE the chat_messages delete (it cannot resolve the row afterwards)',
  );
  const survivingTruncateSyncs = pool.syncPoints.filter((sp) => sp.chat_id === truncateOrderChat.chatId);
  assert(
    survivingTruncateSyncs.length === 1 && survivingTruncateSyncs[0].last_message_id === truncateOrderMessages[1].messageId,
    'truncating invalidates derived memory from the target onward and keeps the earlier sync point',
  );

  // A missing target changes nothing: the invalidation sub-select matches no message, so no sync
  // point is removed, and the call still reports false rather than inventing a position to
  // invalidate from.
  pool.syncPoints.push({
    sync_id: randomUUID(),
    chat_id: orderChat.chatId,
    user_id: USER_A,
    ordinal: 0,
    last_message_id: orderMessages[2].messageId,
  });
  const missing = await store.deleteMessage(USER_A, orderChat.chatId, 'no-such-message-id');
  assert(missing === false, 'deleting a missing message still reports false');
  assert(
    pool.syncPoints.filter((sp) => sp.chat_id === orderChat.chatId).length === 1,
    'and it deletes no derived memory (the invalidation sub-select resolves to nothing)',
  );
}

// --- thumbnails: persisted with the user message, then hidden and swept at 30 days ---
{
  const thumbChat = await store.createChat(USER_A, { title: 'Photo scratch' });
  await store.appendMessages(USER_A, thumbChat.chatId, [
    {
      role: 'user',
      content: 'look at this',
      thumbnails: [{ mimeType: 'image/webp', bytes: Buffer.from('tiny-preview') }],
    },
    { role: 'assistant', content: 'nice photo' },
  ]);
  const detail = await store.getChat(USER_A, thumbChat.chatId);
  assert(detail.messages[0].thumbnails.length === 1, 'a thumbnail round-trips with its user message');
  assert(
    detail.messages[0].thumbnails[0].mimeType === 'image/webp' &&
      detail.messages[0].thumbnails[0].base64 === Buffer.from('tiny-preview').toString('base64'),
    'the thumbnail keeps its mime type and exact bytes',
  );
  assert(detail.messages[1].thumbnails.length === 0, 'the assistant reply carries no thumbnails');

  const lightweight = await store.getChat(USER_A, thumbChat.chatId, { includeThumbnails: false });
  assert(
    lightweight.messages.length === 2 && lightweight.messages[0].thumbnails.length === 0,
    'includeThumbnails: false still returns the messages, just without the optional payload',
  );

  const otherUser = await store.getChat(USER_B, thumbChat.chatId);
  assert(otherUser === undefined, "another user can't see a chat's thumbnails (RLS scoping)");

  // Read-time expiry is what makes a missed sweep harmless: the row is invisible before it's gone.
  pool.thumbnails[0].expires_at = new Date(0).toISOString();
  const hidden = await store.getChat(USER_A, thumbChat.chatId);
  assert(hidden.messages[0].thumbnails.length === 0, 'an expired thumbnail stops being visible immediately');

  const removed = await store.pruneExpiredThumbnails();
  assert(
    removed === 1 && pool.thumbnails.length === 0,
    'the retention sweep deletes expired thumbnail rows across users',
  );
}

// --- reasoning: assistant-only, round-tripped, and copied by a fork ---
{
  const chat = await store.createChat(USER_A, { title: 'Reasoning scratch' });
  const reasoning = 'The question is about Rayleigh scattering, so explain wavelength dependence.';
  await store.appendMessages(USER_A, chat.chatId, [
    { role: 'user', content: 'why is the sky blue?' },
    { role: 'assistant', content: 'Rayleigh scattering.', reasoning, usedTools: true },
  ]);
  const detail = await store.getChat(USER_A, chat.chatId);
  assert(detail.messages[1].reasoning === reasoning, 'appendMessages persists assistant reasoning and getChat returns it');
  assert(detail.messages[1].content === 'Rayleigh scattering.', 'reasoning is stored separately, never folded into content');
  assert(detail.messages[1].usedTools === true, 'appendMessages persists the turn tool marker and getChat returns it');
  assert(detail.messages[0].reasoning === undefined, 'a user message has no reasoning');
  assert(detail.messages[0].usedTools === undefined, 'a user message has no tool marker');

  const forked = await store.forkChat(USER_A, chat.chatId, detail.messages[1].messageId);
  const forkedDetail = await store.getChat(USER_A, forked.chatId);
  assert(forkedDetail.messages.length === 2, 'a fork copies both messages up to the fork point');
  assert(forkedDetail.messages[1].reasoning === reasoning, 'forkChat copies reasoning onto the copied assistant row');
  assert(forkedDetail.messages[1].usedTools === true, 'forkChat copies the turn tool marker too');
  assert(
    forkedDetail.messages[1].messageId !== detail.messages[1].messageId,
    'the fork still assigns fresh message ids (reasoning copy does not reuse the parent row)',
  );
  assert(
    forked.parentChatId === chat.chatId && forked.forkMessageId === detail.messages[1].messageId,
    'fork provenance and the existing id mapping are unchanged',
  );

  // Reasoning is an ordinary nullable column: truncate/delete keep behaving exactly as before.
  const truncated = await store.truncateMessagesFrom(USER_A, forked.chatId, forkedDetail.messages[0].messageId);
  const afterTruncate = await store.getChat(USER_A, forked.chatId);
  assert(
    truncated === true && afterTruncate.messages.length === 0,
    'truncating from the user message removes the reasoning-bearing assistant row too',
  );
  const deleted = await store.deleteMessage(USER_A, chat.chatId, detail.messages[1].messageId);
  const afterDelete = await store.getChat(USER_A, chat.chatId);
  assert(
    deleted === true && afterDelete.messages.length === 1 && afterDelete.messages[0].role === 'user',
    'deleting a reasoning-bearing assistant row leaves the rest of the transcript unchanged',
  );
}

// --- message variants (swipes), in-place editing, and derived-memory invalidation ---
{
  const chat = await store.createChat(USER_A, { title: 'Variants scratch' });
  await store.appendMessages(USER_A, chat.chatId, [
    { role: 'user', content: 'why is the sky blue?' },
    { role: 'assistant', content: 'Because of scattering.', reasoning: 'original reasoning', usedTools: true },
  ]);
  const seeded = await store.getChat(USER_A, chat.chatId);
  const [question, answer] = seeded.messages;
  assert(
    answer.swipes === undefined && answer.activeSwipeId === undefined,
    'a fresh message is canonical: no swipe metadata and no active swipe id',
  );
  assert(pool.swipes.length === 0, 'no swipe rows exist until a variant is written');

  const missingSwipe = await store.recordSwipe(USER_A, chat.chatId, 'no-such-message-id', 'x');
  assert(missingSwipe === undefined, 'recordSwipe on a missing message returns undefined, does not throw');
  const otherUserSwipe = await store.recordSwipe(USER_B, chat.chatId, answer.messageId, 'not yours');
  assert(otherUserSwipe === undefined, "another user cannot record a swipe (RLS scoping)");

  const newContent = 'Because air scatters short wavelengths more.';
  const swiped = await store.recordSwipe(USER_A, chat.chatId, answer.messageId, newContent, 'new reasoning', false);
  assert(swiped.content === newContent, 'recordSwipe makes the new content the active one');
  assert(swiped.reasoning === 'new reasoning', 'the new variant carries its own reasoning');
  assert(swiped.usedTools === undefined, 'the new variant carries its own (false) tool marker');
  assert(
    swiped.swipes.index === 1 && swiped.swipes.count === 2,
    'the stashed original is swipe #0, the new content is #1 (count 2, index 1)',
  );
  const answerSwipes = pool.swipes.filter((s) => s.message_id === answer.messageId);
  assert(
    answerSwipes[0].content === 'Because of scattering.' && answerSwipes[0].reasoning === 'original reasoning',
    'the original content and its reasoning are preserved verbatim as swipe #0',
  );
  assert(answerSwipes[0].used_tools === true, 'swipe #0 keeps the original turn tool marker');
  assert(
    swiped.activeSwipeId === answerSwipes[1].swipe_id && answerSwipes[1].content === newContent,
    'activeSwipeId names the newly appended variant',
  );

  const afterSwipe = await store.getChat(USER_A, chat.chatId);
  assert(
    afterSwipe.session.updatedAt > seeded.session.updatedAt,
    "recordSwipe bumps the chat's updated_at (the conversation changed)",
  );
  assert(
    afterSwipe.messages[1].content === newContent &&
      afterSwipe.messages[1].swipes.index === 1 &&
      afterSwipe.messages[1].swipes.count === 2,
    'getChat returns the swipe metadata automatically',
  );
  assert(afterSwipe.messages[0].swipes === undefined, 'the untouched user message stays canonical');

  const beforeCycle = afterSwipe.session.updatedAt;
  const prev = await store.cycleSwipe(USER_A, chat.chatId, answer.messageId, 'prev');
  assert(
    prev.status === 'switched' && prev.message.content === 'Because of scattering.',
    'cycle prev switches back to the original content',
  );
  assert(
    prev.message.reasoning === 'original reasoning',
    'reasoning travels per variant and is mirrored onto the active message',
  );
  assert(prev.message.usedTools === true, 'the tool marker travels per variant and is mirrored too');
  assert(prev.message.swipes.index === 0 && prev.message.swipes.count === 2, 'swipe metadata follows the active variant');
  const afterPrev = await store.getChat(USER_A, chat.chatId);
  assert(
    afterPrev.session.updatedAt > beforeCycle,
    "a successful cycle bumps the chat's updated_at",
  );

  const beforeEndCycle = afterPrev.session.updatedAt;
  const prevAgain = await store.cycleSwipe(USER_A, chat.chatId, answer.messageId, 'prev');
  assert(prevAgain.status === 'no_earlier_swipe', 'prev at the first variant reports no_earlier_swipe');
  const afterEndCycle = await store.getChat(USER_A, chat.chatId);
  assert(
    afterEndCycle.session.updatedAt === beforeEndCycle,
    'an end-of-list cycle changes nothing, so it does not bump updated_at',
  );

  const next = await store.cycleSwipe(USER_A, chat.chatId, answer.messageId, 'next');
  assert(
    next.status === 'switched' && next.message.content === newContent,
    'cycle next returns to the newer variant',
  );
  assert(next.message.reasoning === 'new reasoning', 'the newer variant brings its own reasoning back');
  assert(next.message.usedTools === undefined, 'and its own false tool marker');
  const nextAgain = await store.cycleSwipe(USER_A, chat.chatId, answer.messageId, 'next');
  assert(
    nextAgain.status === 'needs_regenerate',
    'next at the last variant reports needs_regenerate (no LLM call in this block)',
  );
  assert(
    (await store.cycleSwipe(USER_A, chat.chatId, 'no-such-message-id', 'next')) === undefined,
    'cycleSwipe on a missing message returns undefined',
  );
  assert((await store.getChat(USER_A, chat.chatId)).messages.length === 2, 'cycling never changes the transcript length');

  // --- in-place editing: same variant path, no truncation, no later-message changes ---
  const editChat = await store.createChat(USER_A, { title: 'Edit scratch' });
  await store.appendMessages(USER_A, editChat.chatId, [
    { role: 'user', content: 'U1' },
    { role: 'assistant', content: 'A1' },
  ]);
  await store.appendMessages(USER_A, editChat.chatId, [
    { role: 'user', content: 'U2' },
    { role: 'assistant', content: 'A2' },
  ]);
  const beforeEdit = await store.getChat(USER_A, editChat.chatId);
  const edited = await store.editMessageContent(USER_A, editChat.chatId, beforeEdit.messages[0].messageId, 'U1 edited');
  assert(edited.content === 'U1 edited', 'editMessageContent rewrites the message in place');
  assert(edited.reasoning === undefined, 'a user-typed edit carries no reasoning');
  assert(edited.swipes.index === 1 && edited.swipes.count === 2, 'the prior content is preserved as a swipe on the first edit');
  const afterEdit = await store.getChat(USER_A, editChat.chatId);
  assert(
    afterEdit.session.updatedAt > beforeEdit.session.updatedAt,
    "editMessageContent bumps the chat's updated_at (the conversation changed)",
  );
  assert(
    afterEdit.messages.length === 4 &&
      afterEdit.messages.map((m) => m.content).join(',') === 'U1 edited,A1,U2,A2',
    'editing a message changes nothing else: no truncation, later messages survive untouched',
  );
  const beforeNoopEdit = await store.getChat(USER_A, editChat.chatId);
  const noopEdit = await store.editMessageContent(USER_A, editChat.chatId, beforeEdit.messages[0].messageId, 'U1 edited');
  const afterNoopEdit = await store.getChat(USER_A, editChat.chatId);
  assert(
    noopEdit.swipes.count === 2 && noopEdit.content === 'U1 edited',
    'editing to the exact current content is a no-op that mints no junk swipe',
  );
  assert(
    afterNoopEdit.session.updatedAt === beforeNoopEdit.session.updatedAt,
    'a no-op edit does not bump updated_at (the chat did not actually change)',
  );
  assert(
    (await store.editMessageContent(USER_A, editChat.chatId, 'no-such-message-id', 'x')) === undefined,
    'editing a missing message returns undefined',
  );
  assert(
    (await store.editMessageContent(USER_B, editChat.chatId, beforeEdit.messages[0].messageId, 'not yours')) === undefined,
    "another user cannot edit a message in someone else's chat (RLS scoping)",
  );

  // --- cascade on delete/truncate (the real table's FK does this; the fake emulates it) ---
  const cascadeChat = await store.createChat(USER_A, { title: 'Cascade scratch' });
  await store.appendMessages(USER_A, cascadeChat.chatId, [
    { role: 'user', content: 'C1' },
    { role: 'assistant', content: 'C2' },
  ]);
  const cascadeRows = (await store.getChat(USER_A, cascadeChat.chatId)).messages;
  await store.recordSwipe(USER_A, cascadeChat.chatId, cascadeRows[1].messageId, 'C2 variant');
  assert(
    pool.swipes.filter((s) => s.message_id === cascadeRows[1].messageId).length === 2,
    'the cascade fixture really has swipe rows to remove',
  );
  await store.deleteMessage(USER_A, cascadeChat.chatId, cascadeRows[1].messageId);
  assert(
    pool.swipes.filter((s) => s.message_id === cascadeRows[1].messageId).length === 0,
    'deleting a message cascades its swipe rows (no separate cleanup path)',
  );

  const truncateChat = await store.createChat(USER_A, { title: 'Truncate cascade scratch' });
  await store.appendMessages(USER_A, truncateChat.chatId, [
    { role: 'user', content: 'T1' },
    { role: 'assistant', content: 'T2' },
  ]);
  const truncateRows = (await store.getChat(USER_A, truncateChat.chatId)).messages;
  await store.recordSwipe(USER_A, truncateChat.chatId, truncateRows[1].messageId, 'T2 variant');
  await store.truncateMessagesFrom(USER_A, truncateChat.chatId, truncateRows[1].messageId);
  assert(
    pool.swipes.filter((s) => s.message_id === truncateRows[1].messageId).length === 0,
    'truncating from a message cascades the swipe rows of everything it removes',
  );

  // --- a fork copies the active content only, never the variant history ---
  const parentBeforeFork = await store.getChat(USER_A, editChat.chatId);
  const swipesBeforeFork = pool.swipes.length;
  const forked = await store.forkChat(USER_A, editChat.chatId, parentBeforeFork.messages[3].messageId);
  const forkedDetail = await store.getChat(USER_A, forked.chatId);
  assert(forkedDetail.messages[0].content === 'U1 edited', 'a fork copies the active variant content, not the stashed one');
  assert(
    forkedDetail.messages.every((m) => m.swipes === undefined && m.activeSwipeId === undefined),
    'a forked chat starts canonical: no swipe metadata and no active_swipe_id',
  );
  assert(pool.swipes.length === swipesBeforeFork, 'forking writes no swipe rows');

  // --- derived memory invalidation: restore points at/after the edit go, earlier ones survive ---
  const memoryChat = await store.createChat(USER_A, { title: 'Memory invalidation scratch' });
  await store.appendMessages(USER_A, memoryChat.chatId, [
    { role: 'user', content: 'M1' },
    { role: 'assistant', content: 'M2' },
  ]);
  await store.appendMessages(USER_A, memoryChat.chatId, [
    { role: 'user', content: 'M3' },
    { role: 'assistant', content: 'M4' },
  ]);
  const memoryMessages = (await store.getChat(USER_A, memoryChat.chatId)).messages;
  const syncEarly = {
    sync_id: randomUUID(),
    chat_id: memoryChat.chatId,
    user_id: USER_A,
    ordinal: 0,
    last_message_id: memoryMessages[1].messageId,
  };
  const syncLate = {
    sync_id: randomUUID(),
    chat_id: memoryChat.chatId,
    user_id: USER_A,
    ordinal: 1,
    last_message_id: memoryMessages[3].messageId,
  };
  pool.syncPoints.push(syncEarly, syncLate);

  await store.editMessageContent(USER_A, memoryChat.chatId, memoryMessages[2].messageId, 'M3 edited');
  const survivingSyncs = pool.syncPoints.filter((sp) => sp.chat_id === memoryChat.chatId);
  assert(
    survivingSyncs.length === 1 && survivingSyncs[0].sync_id === syncEarly.sync_id,
    'editing a message deletes sync points whose restore point is at/after it, and keeps earlier ones',
  );

  // An edit at the very start must not leave any summary describing the old conversation.
  await store.editMessageContent(USER_A, memoryChat.chatId, memoryMessages[0].messageId, 'M1 edited');
  assert(
    pool.syncPoints.filter((sp) => sp.chat_id === memoryChat.chatId).length === 0,
    'an earlier edit invalidates every later sync point (no stale summaries survive)',
  );

  // recordSwipe shares the same invalidation path: a restore point before the swiped message
  // survives, one at the message itself is removed.
  pool.syncPoints.push({ ...syncEarly, sync_id: randomUUID(), last_message_id: memoryMessages[0].messageId });
  await store.recordSwipe(USER_A, memoryChat.chatId, memoryMessages[1].messageId, 'M2 variant', 'r');
  assert(
    pool.syncPoints.filter((sp) => sp.chat_id === memoryChat.chatId).length === 1,
    'recordSwipe keeps a sync point whose restore point is before the swiped message',
  );
  pool.syncPoints.push({ ...syncEarly, sync_id: randomUUID() });
  await store.recordSwipe(USER_A, memoryChat.chatId, memoryMessages[1].messageId, 'M2 variant 2', 'r2');
  assert(
    pool.syncPoints.filter((sp) => sp.chat_id === memoryChat.chatId).length === 1,
    "a swipe at a sync point's restore point removes that sync point (at-or-after includes the message)",
  );
}


{
  const deleted = await store.deleteChat(USER_A, created.chatId);
  assert(deleted === true, 'deleteChat reports success');
  const detail = await store.getChat(USER_A, created.chatId);
  assert(detail === undefined, 'a deleted chat is gone');
  const deletedAgain = await store.deleteChat(USER_A, created.chatId);
  assert(deletedAgain === false, 'deleting a missing chat reports false, does not throw');
}

// --- filterToolRegistry ---
{
  const full = createToolRegistry([
    { definition: { name: 'alpha', description: 'a', parameters: {} }, handler: async () => 'a' },
    { definition: { name: 'beta', description: 'b', parameters: {} }, handler: async () => 'b' },
  ]);
  const filtered = filterToolRegistry(full, ['beta']);
  assert(filtered.definitions().length === 1 && filtered.definitions()[0].name === 'beta', 'filterToolRegistry restricts definitions()');
  assert(filtered.get('beta') !== undefined, 'an allowed tool still resolves');
  assert(filtered.get('alpha') === undefined, 'a non-allowed tool no longer resolves, even though it exists underneath');
  const none = filterToolRegistry(full, []);
  assert(none.definitions().length === 0, 'an empty allow-list yields no tools at all');
}

if (process.exitCode) {
  console.error('\nchat sessions verification FAILED');
  process.exit(1);
}
console.log('\nchat sessions verification passed');

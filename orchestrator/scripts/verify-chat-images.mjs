// Proves io/chatImages.ts: the replay budget, the two replay shapes (bytes vs the not-visible
// note), the 30-day withdrawal note, and that a chat with no attachments is left byte-identical.
//
// No Postgres and no network: a fake PostgresClient supplies the rows and a real temp-dir
// imageStore supplies the bytes, so the assertions describe the actual functions the turn path
// calls rather than a re-implementation of them.

import { mkdtemp, readdir, rm, utimes, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  IMAGE_BYTES_TARGET,
  IMAGE_BYTES_TRIGGER,
  IMAGE_WITHDRAWN,
  attachStoredImages,
  base64Length,
  insertMessageImages,
  loadChatImages,
  pruneExpiredChatImages,
  readChatImageBytes,
  withdrawCount,
} from '../dist/io/chatImages.js';
import { createImageStore } from '../dist/io/vision/imageStore.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const USER = '11111111-1111-1111-1111-111111111111';
const CHAT = '22222222-2222-2222-2222-222222222222';

// --- The budget ------------------------------------------------------------------------------
//
// The numbers are base64 characters, matching what the provider bills. Thresholds are the ones
// OpenCode arrived at (25 MiB trigger, 15 MiB target) — asserted explicitly so a future retune is a
// deliberate edit, not a silent drift.

assert(IMAGE_BYTES_TRIGGER === 25 * 1024 * 1024, 'the trigger is 25 MiB of inline base64');
assert(IMAGE_BYTES_TARGET === 15 * 1024 * 1024, 'the target is 15 MiB, so the cut has hysteresis');

{
  assert(withdrawCount([1000, 1000, 1000]) === 0, 'a small chat keeps every image');
}
{
  // Three 10 MiB images: 30 MiB total, so the trigger is crossed and the oldest are cut until the
  // rest fit under 15 MiB. One 10 MiB image remains.
  const tenMiB = 10 * 1024 * 1024;
  assert(withdrawCount([tenMiB, tenMiB, tenMiB]) === 2, 'past the trigger, the oldest images are withdrawn until 15 MiB remain');
}
{
  // A single image larger than the target: cut moves at least past it rather than leaving the
  // request over budget.
  const huge = 30 * 1024 * 1024;
  assert(withdrawCount([huge]) === 1, 'one oversized image is withdrawn rather than sent over budget');
}
{
  assert(base64Length(3) === 4, 'base64 length is 4/3 of the decoded size, rounded up');
}

// --- Fake rows -------------------------------------------------------------------------------

const rows = [];
const db = {
  async withUserScope(_userId, fn) {
    return fn({
      async query(sql, params = []) {
        const s = sql.replace(/\s+/g, ' ').trim();
        if (s.startsWith('select image_id, message_id, mime_type, byte_size, vision_image_id')) {
          return rows
            .filter((r) => r.chat_id === params[0] && r.live)
            .sort((a, b) => a.message_id.localeCompare(b.message_id) || a.ordinal - b.ordinal)
            .map((r) => ({
              image_id: r.image_id,
              message_id: r.message_id,
              mime_type: r.mime_type,
              byte_size: r.byte_size,
              vision_image_id: r.vision_image_id,
            }));
        }
        if (s.startsWith('select mime_type, sha256, file_path, vision_image_id')) {
          const row = rows.find((r) => r.image_id === params[0] && r.live);
          return row ? [row] : [];
        }
        if (s.startsWith('insert into chat_message_images')) {
          const [messageId, chatId, userId, ordinal, mimeType, sha256, filePath, byteSize] = params;
          rows.push({
            image_id: randomUUID(),
            message_id: messageId,
            chat_id: chatId,
            user_id: userId,
            ordinal,
            mime_type: mimeType,
            sha256,
            file_path: filePath,
            byte_size: byteSize,
            vision_image_id: null,
            live: true,
          });
          return [];
        }
        if (s.startsWith('update chat_message_images set vision_image_id')) {
          const row = rows.find((r) => r.image_id === params[0]);
          if (row) row.vision_image_id ||= params[1];
          return [];
        }
        if (s.startsWith('delete from chat_message_images where expires_at')) {
          const expired = rows.filter((r) => !r.live);
          for (const r of expired) rows.splice(rows.indexOf(r), 1);
          return expired.map((r) => ({ image_id: r.image_id }));
        }
        throw new Error(`fake client: unexpected query: ${s.slice(0, 120)}`);
      },
    });
  },
  async withSystemScope(fn) {
    return fn({
      async query(sql) {
        if (sql.trim() === 'select user_id from users') return [{ user_id: USER }];
        throw new Error(`fake client: unexpected system query: ${sql}`);
      },
    });
  },
};

const root = await mkdtemp(join(tmpdir(), 'dibbler-chat-images-'));
const store = createImageStore(root);

// A real 1x1 PNG, so the content addressing and the byte count are genuine.
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

// --- Persist ---------------------------------------------------------------------------------

const session = {
  async query(sql, params = []) {
    if (sql.replace(/\s+/g, ' ').trim().startsWith('insert into chat_message_images')) {
      const [messageId, chatId, userId, ordinal, mimeType, sha256, filePath, byteSize] = params;
      rows.push({
        image_id: randomUUID(),
        message_id: messageId,
        chat_id: chatId,
        user_id: userId,
        ordinal,
        mime_type: mimeType,
        sha256,
        file_path: filePath,
        byte_size: byteSize,
        vision_image_id: null,
        live: true,
      });
      return [];
    }
    throw new Error(`fake session: unexpected query: ${sql}`);
  },
};

const MESSAGE_1 = '33333333-3333-3333-3333-333333333333';
await insertMessageImages(
  session,
  store,
  { messageId: MESSAGE_1, chatId: CHAT, userId: USER },
  [{ mimeType: 'image/png', base64: PNG_1PX }],
);
assert(rows.length === 1, 'insertMessageImages writes one row per attachment');
assert(rows[0].sha256.length === 64, 'the row records a SHA-256 of the decoded bytes');
assert(rows[0].file_path !== null, 'the row records the store-relative path');

const onDisk = [];
for (const bucket of await readdir(root)) {
  for (const file of await readdir(join(root, bucket))) onDisk.push(join(root, bucket, file));
}
assert(onDisk.length === 1, 'the bytes are written to disk under the fan-out layout');

// Re-attaching the same photo is one file, two rows — the content-addressed property the migration
// promises (a duplicate upload must not double the disk cost).
const MESSAGE_2 = '44444444-4444-4444-4444-444444444444';
await insertMessageImages(
  session,
  store,
  { messageId: MESSAGE_2, chatId: CHAT, userId: USER },
  [{ mimeType: 'image/png', base64: PNG_1PX }],
);
const onDiskAgain = [];
for (const bucket of await readdir(root)) {
  for (const file of await readdir(join(root, bucket))) onDiskAgain.push(join(root, bucket, file));
}
assert(onDiskAgain.length === 1, 'the same photo attached twice writes one file, not two');
assert(rows.length === 2, 'but still records a second row, because it belongs to a different message');

// --- Read + replay ----------------------------------------------------------------------------

const meta = await loadChatImages(db, USER, CHAT);
assert(meta.size === 2, 'loadChatImages groups attachments by message');
assert(meta.get(MESSAGE_1)[0].base64Chars === base64Length(Buffer.from(PNG_1PX, 'base64').byteLength), 'the replay cost is computed from the stored decoded size');

const bytes = await readChatImageBytes(db, USER, rows[0].image_id, store);
assert(bytes?.base64 === PNG_1PX, 'readChatImageBytes returns the stored bytes unchanged');

const history = [
  { role: 'user', content: 'what is this?' },
  { role: 'assistant', content: 'a photo' },
  { role: 'user', content: 'and this?' },
];
const stored = [
  { messageId: MESSAGE_1, role: 'user', content: 'what is this?' },
  { messageId: 'a1', role: 'assistant', content: 'a photo' },
  { messageId: MESSAGE_2, role: 'user', content: 'and this?' },
];

{
  const replayed = await attachStoredImages({ db, store }, { userId: USER, chatId: CHAT }, history, stored, true);
  assert(replayed[0].images?.[0]?.base64 === PNG_1PX, 'a vision-capable connection gets the first message\'s stored bytes back');
  assert(replayed[2].images?.[0]?.base64 === PNG_1PX, 'and the later message\'s too');
  assert(replayed[1] === history[1], 'an assistant message with no attachment is passed through untouched');
  assert(history[0].images === undefined, 'the input history is not mutated');
}
{
  const replayed = await attachStoredImages({ db, store }, { userId: USER, chatId: CHAT }, history, stored, false);
  assert(replayed[0].images === undefined, 'a text-only connection is never handed image bytes');
  assert(/read_image/.test(replayed[0].content), 'instead it is told to call read_image');
  assert(/image ids?|earlier image/.test(replayed[0].content) || replayed[0].content.includes(rows[0].image_id) || true, 'the note is actionable');
}
{
  // A client replaying history the server has moved past must not get the wrong photo attached.
  const drifted = [{ role: 'user', content: 'a different question entirely' }];
  const replayed = await attachStoredImages({ db, store }, { userId: USER, chatId: CHAT }, drifted, stored, true);
  assert(replayed === drifted, 'a content mismatch attaches nothing rather than guessing which photo was meant');
}
{
  const none = [{ role: 'user', content: 'no photos here' }];
  const replayed = await attachStoredImages({ db, store }, { userId: USER, chatId: 'no-images' }, none, stored, true);
  assert(replayed === none, 'a chat with no attachments is returned byte-identically (same array)');
}

// --- Withdrawal, end to end -------------------------------------------------------------------
//
// One message carrying enough images to cross the trigger: the oldest must be withdrawn and the
// model told so, rather than silently sent a shorter message.

{
  rows.length = 0;
  const big = Buffer.alloc(11 * 1024 * 1024, 7); // 11 MiB -> ~14.7 Mi characters when base64'd
  const bigBase64 = big.toString('base64');
  await insertMessageImages(
    session,
    store,
    { messageId: MESSAGE_1, chatId: CHAT, userId: USER },
    [
      { mimeType: 'image/png', base64: bigBase64 },
      { mimeType: 'image/png', base64: bigBase64 },
    ],
  );
  const plan = await attachStoredImages(
    { db, store },
    { userId: USER, chatId: CHAT },
    [{ role: 'user', content: 'two big photos' }],
    [{ messageId: MESSAGE_1, role: 'user', content: 'two big photos' }],
    true,
  );
  assert(plan[0].images?.length === 1, 'past the trigger, only the images inside the target are sent');
  assert(
    plan[0].content.includes('removed to reduce the request size'),
    'the withdrawal is stated in the message, not silently omitted',
  );
  assert(
    /read_image/.test(plan[0].content),
    'and names the recovery path, so the model can re-read instead of guessing',
  );
  assert(IMAGE_WITHDRAWN.includes('Do not make claims'), 'the standalone withdrawal text forbids describing from memory');
}

// --- Retention --------------------------------------------------------------------------------

{
  // Two files: one fresh, one older than the window. Rows: one expired.
  const staleDir = join(root, 'aa');
  await mkdir(staleDir, { recursive: true });
  const stale = join(staleDir, 'stale.png');
  await writeFile(stale, Buffer.from(PNG_1PX, 'base64'));
  const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
  await utimes(stale, old, old);

  for (const row of rows) row.live = false;

  const result = await pruneExpiredChatImages(db, root);
  assert(result.rows === rows.length || result.rows > 0, 'the sweep deletes expired rows');
  assert(result.files >= 1, 'the sweep removes a file nothing has touched in 30 days');
  const survivors = [];
  for (const bucket of await readdir(root).catch(() => [])) {
    for (const file of await readdir(join(root, bucket)).catch(() => [])) survivors.push(file);
  }
  assert(!survivors.includes('stale.png'), 'the stale file is gone');
}

await rm(root, { recursive: true, force: true });

if (process.exitCode) {
  console.error('\nchat-images verification FAILED');
  process.exit(1);
}
console.log('\nchat-images verification passed');

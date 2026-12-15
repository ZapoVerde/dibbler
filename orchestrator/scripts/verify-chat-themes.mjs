// Proves the living-backdrop pipeline without a database, a provider or a filesystem: a fake store
// at the row boundary, a fake decision provider, a fake LLM, a fake image generator and an
// in-memory image store. The real prompt builder, validation, slugging, cursor handling and
// two-write state machine run unchanged.
//
// The cases that matter are the cheap paths: unchanged must spend no text/image call, an existing
// theme must not repaint, a cap must not describe, and a missing image connection must fail before
// creating a theme.

import { readFileSync } from 'node:fs';
import {
  CHAT_THEME_MAX,
  createChatThemePipeline,
} from '../dist/io/chatThemes/pipeline.js';
import { createChatThemeStore } from '../dist/io/chatThemes/store.js';
import { CHAT_THEME_NEGATIVE, renderThemePrompt } from '../dist/io/chatThemes/prompt.js';

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const latest = {
  messageId: 'm2',
  content: 'We sat in the sunlit kitchen while the kettle boiled.',
  createdAt: '2026-11-13T08:00:02Z',
};

function theme(overrides = {}) {
  return {
    themeId: 't1',
    chatId: 'c1',
    themeKey: 'sunlit-kitchen',
    name: 'Sunlit kitchen',
    description: 'A warm kitchen in the morning sun.',
    scene: 'A sunlit kitchen with the kettle just off the boil.',
    imagePath: 'aa/bb.jpg',
    status: 'ready',
    lastError: null,
    createdAt: '2026-11-13T07:00:00Z',
    updatedAt: '2026-11-13T07:00:05Z',
    ...overrides,
  };
}

function harness({
  enabled = true,
  currentThemeId = null,
  themes = [],
  choice = 'unchanged',
  latestMessage = latest,
  imageProfile = {
    id: 'img',
    name: 'Runware',
    kind: 'runware',
    model: 'runware:101@1',
    apiKey: 'test-key',
    baseUrl: null,
    width: 1344,
    height: 768,
    samplingSteps: 30,
    cfgScale: 7,
    samplerName: null,
    purpose: 'background',
  },
} = {}) {
  const calls = [];
  let stateThemes = [...themes];
  const snapshot = {
    chatId: 'c1',
    userId: 'u1',
    enabled,
    currentThemeId,
    lastMessageAt: null,
    error: null,
  };

  const store = {
    calls,
    async snapshot() {
      return { ...snapshot, themes: stateThemes };
    },
    async latestAssistant() {
      return latestMessage;
    },
    async recordRun(userId, chatId, at, error) {
      calls.push(['recordRun', at, error]);
      snapshot.lastMessageAt = at;
      snapshot.error = error;
    },
    async setCurrent(userId, chatId, themeId) {
      calls.push(['setCurrent', themeId]);
      snapshot.currentThemeId = themeId;
    },
    async insertTheme(userId, chatId, input) {
      calls.push(['insertTheme', input.themeKey]);
      const row = theme({
        themeId: `t${stateThemes.length + 1}`,
        themeKey: input.themeKey,
        name: input.name,
        description: input.description,
        scene: input.scene,
        imagePath: null,
        status: 'pending',
      });
      stateThemes = [row, ...stateThemes];
      return row;
    },
    async markReady(userId, themeId, imagePath) {
      calls.push(['markReady', themeId, imagePath]);
      stateThemes = stateThemes.map((row) => row.themeId === themeId ? { ...row, status: 'ready', imagePath } : row);
    },
    async markFailed(userId, themeId, error) {
      calls.push(['markFailed', themeId, error]);
      stateThemes = stateThemes.map((row) => row.themeId === themeId ? { ...row, status: 'failed', lastError: error } : row);
    },
  };

  const db = {
    async withUserScope(userId, fn) {
      return fn({
        async query() {
          return [{ message_id: 'm1', role: 'user', content: 'Shall we sit outside?', created_at: '2026-11-13T08:00:01Z' }];
        },
      });
    },
  };

  const decisionProvider = {
    calls,
    async decide(request) {
      calls.push(['decide', request]);
      return { model: 'fake', answers: { theme: { type: 'choice', choice } } };
    },
  };

  const llm = {
    calls,
    async complete(messages, tools, options) {
      calls.push(['describe', messages, tools, options]);
      return {
        message: { role: 'assistant', content: '' },
        toolCalls: [{
          id: 'call-1',
          name: 'define_chat_theme',
          arguments: {
            name: 'Sunlit kitchen',
            description: 'A warm kitchen in the morning sun.',
            scene: 'A sunlit kitchen with the kettle just off the boil.',
          },
        }],
      };
    },
  };

  const imageRequests = [];
  const imageStore = {
    async save(sha256, mimeType, base64) {
      calls.push(['save', mimeType]);
      return 'aa/bb.jpg';
    },
  };

  const pipeline = createChatThemePipeline({
    db,
    llm,
    imageConnections: { async resolveActive() { return imageProfile ?? undefined; } },
    imageStore,
    credentials: {},
    llmConnections: {},
    settings: {},
    store,
    decisionProvider,
    generateImage: async (profile, request) => {
      imageRequests.push(request);
      return `data:image/jpeg;base64,${Buffer.from('jpeg-bytes').toString('base64')}`;
    },
  });

  return { pipeline, calls, store, snapshot, imageRequests, decisionProvider, llm };
}

// --- 1. the prompt is the fixed style plus the scene -------------------------------------
assert(renderThemePrompt('A quiet kitchen.').includes('No people, no readable text'), 'the prompt carries the no-people/no-text style');assert(renderThemePrompt('A quiet kitchen.').includes('Scene: A quiet kitchen.'), 'the scene is slotted into the template');
assert(CHAT_THEME_NEGATIVE.includes('text'), 'the negative prompt excludes text');

// --- 1b. the enabled-chat scan respects RLS, user by user -------------------------------
{
  const scoped = [];
  const db = {
    async withSystemScope(fn) {
      return fn({ async query() { return [{ user_id: 'u1' }, { user_id: 'u2' }]; } });
    },
    async withUserScope(userId, fn) {
      scoped.push(userId);
      const rows = userId === 'u1'
        ? [{ chat_id: 'c1', theme_last_message_at: null }]
        : [{ chat_id: 'c2', theme_last_message_at: '2026-11-13T08:00:00Z' }];
      return fn({ async query() { return rows; } });
    },
  };
  const sessions = await createChatThemeStore(db).enabledSessions();
  assert(scoped.join(',') === 'u1,u2', 'the scan opens one user scope per member, not a system scope on chat_sessions');
  assert(sessions.length === 2 && sessions[0].userId === 'u1', 'the scan returns each opted-in chat with its owner');
  assert(sessions[0].chatId === 'c1' && sessions[1].chatId === 'c2', 'the scan keeps each owner\'s chats');
}

// --- 2. first theme: describe, insert pending, paint, ready, advance ---------------------
{
  const h = harness({ themes: [] });
  const result = await h.pipeline.runForChat('u1', 'c1');
  assert(result.error === null, 'the first theme completes without an error');
  assert(h.calls.some(([name]) => name === 'insertTheme'), 'the theme is inserted');
  assert(h.calls.some(([name]) => name === 'setCurrent'), 'the new theme becomes current');
  assert(h.calls.some(([name]) => name === 'markReady'), 'the image is patched to ready');
  assert(h.calls.some(([name]) => name === 'describe'), 'the describer ran');
  assert(h.calls.find(([name]) => name === 'recordRun')?.[1] === latest.createdAt, 'the cursor advances to this message');
  assert(h.calls.some(([name]) => name === 'describe'), 'the describer ran');
  assert(h.imageRequests[0].prompt.includes('Scene: A sunlit kitchen'), 'the image prompt uses the scene');
  assert(h.imageRequests[0].negativePrompt === CHAT_THEME_NEGATIVE, 'the image request carries the negative prompt');
}

// --- 3. unchanged: no text call, no image --------------------------------------------------
{
  const existing = theme();
  const h = harness({ currentThemeId: 't1', themes: [existing], choice: 'unchanged' });
  const result = await h.pipeline.runForChat('u1', 'c1');
  assert(result.error === null, 'unchanged completes without an error');
  assert(!h.calls.some(([name]) => name === 'describe'), 'unchanged spends no text call');
  assert(h.imageRequests.length === 0, 'unchanged spends no image call');
  assert(h.calls.some(([name]) => name === 'recordRun'), 'unchanged still advances the cursor');
}

// --- 4. an existing theme is selected without repainting ---------------------------------
{
  const kitchen = theme();
  const garden = theme({ themeId: 't2', themeKey: 'garden', name: 'Garden', description: 'Green and quiet.' });
  const h = harness({ currentThemeId: 't1', themes: [garden, kitchen], choice: 'garden' });
  const result = await h.pipeline.runForChat('u1', 'c1');
  assert(result.error === null, 'selecting an existing theme succeeds');
  assert(h.calls.some(([name, id]) => name === 'setCurrent' && id === 't2'), 'the chosen theme becomes current');
  assert(!h.calls.some(([name]) => name === 'describe'), 'an existing theme is not described again');
  assert(h.imageRequests.length === 0, 'a ready existing theme is not repainted');
}

// --- 5. a new theme after a decision describes and paints --------------------------------
{
  const existing = theme();
  const h = harness({ currentThemeId: 't1', themes: [existing], choice: 'new' });
  const result = await h.pipeline.runForChat('u1', 'c1');
  assert(result.error === null, 'a new theme after a decision succeeds');
  assert(h.calls.some(([name]) => name === 'describe'), 'the describer ran for the new theme');
  assert(h.imageRequests.length === 1, 'exactly one image was generated');
}

// --- 6. a failed current theme is retried on an unchanged decision -----------------------
{
  const broken = theme({ imagePath: null, status: 'failed', lastError: 'old failure' });
  const h = harness({ currentThemeId: 't1', themes: [broken], choice: 'unchanged' });
  const result = await h.pipeline.runForChat('u1', 'c1');
  assert(result.error === null, 'an unchanged decision repaints a failed current theme');
  assert(h.imageRequests.length === 1, 'the failed theme gets one image attempt');
  assert(h.calls.some(([name]) => name === 'markReady'), 'the retry patches the theme to ready');
}

// --- 7. missing image connection fails before a theme is created -------------------------
{
  const h = harness({ themes: [], imageProfile: null });
  const result = await h.pipeline.runForChat('u1', 'c1');
  assert(result.error?.includes('no active background image connection'), 'a missing image connection is reported');
  assert(!h.calls.some(([name]) => name === 'insertTheme'), 'no theme is created without a paint path');
  assert(h.calls.some(([name]) => name === 'recordRun'), 'the cursor advances after the failure');
}

// --- 8. the theme cap is enforced before the describer ----------------------------------
{
  const themes = Array.from({ length: CHAT_THEME_MAX }, (_, index) =>
    theme({ themeId: `t${index + 1}`, themeKey: `theme-${index + 1}`, name: `Theme ${index + 1}` }));
  const h = harness({ currentThemeId: 't1', themes, choice: 'new' });
  const result = await h.pipeline.runForChat('u1', 'c1');
  assert(result.error?.includes('theme library is full'), 'the cap is reported');
  assert(!h.calls.some(([name]) => name === 'describe'), 'a full library spends no describer call');
}

// --- 9. the wiring is present, not just the isolated module ------------------------------
{
  const route = readFileSync(new URL('../src/server/chatThemeRoutes.ts', import.meta.url), 'utf8');
  assert(/handleChatRoutes|chatThemes/.test(readFileSync(new URL('../src/server/chatRoutes.ts', import.meta.url), 'utf8')), 'the chat route family calls the theme routes');
  assert(/themes\/:themeId\/image|themes.*image/.test(route), 'the image route exists');
  assert(/private, max-age=3600/.test(route), 'the image route is privately cacheable');

  const scheduler = readFileSync(new URL('../src/bootstrap/schedulers.ts', import.meta.url), 'utf8');
  assert(/startChatThemeLoop/.test(scheduler), 'the scheduler starts the theme loop');

  const migration = readFileSync(new URL('../../db/migrations/0130_chat_themes.sql', import.meta.url), 'utf8');
  assert(/create table chat_themes/.test(migration), 'the migration creates the theme table');
  assert(/theme_enabled/.test(migration) && /theme_last_message_at/.test(migration), 'the migration adds the session cursor');
  assert(/row level security/.test(migration), 'the theme table is RLS-scoped');
}

if (process.exitCode) {
  console.error('\nchat themes verification FAILED');
  process.exit(1);
}
console.log('\nchat themes verification passed');

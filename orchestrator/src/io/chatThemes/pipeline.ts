/**
 * @file orchestrator/src/io/chatThemes/pipeline.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — the decision/describe/paint flow for one chat
 * @description
 * The Vistalyze-shaped pipeline, deliberately outside the turn path. A worker calls this only when
 * an enabled chat has a newer assistant message than its cursor. The flow is:
 *
 *   1. One `choice` decision: unchanged / an existing theme / new. It carries the current theme,
 *      the recent transcript and the theme names+descriptions; no image prompt is sent to it.
 *   2. For a new theme (or the first theme), a forced-schema text call names it, writes a matching
 *      description and a one-sentence scene.
 *   3. The scene is wrapped in the fixed style template and painted through the active `background`
 *      image connection. The bytes are stored locally; the provider URL never leaves this module.
 *
 * Every theme row is inserted `pending` and patched `ready`/`failed`, so the UI can show progress
 * and a failure instead of a blank. The cursor advances even after a failure — a bad message must
 * not be retried forever; the next assistant message (or a re-enable) tries again.
 *
 * The describer sees the transcript, so its system prompt is a privacy instruction, not a
 * formality: describe light, place-type and mood, never names, addresses, health or money.
 *
 * @api-declaration
 *   createChatThemePipeline(deps) — { runForChat(userId, chatId), paintTheme(userId, chatId, theme) }
 *   CHAT_THEME_MAX — the generated-theme cap per chat
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, decision model, LLM, image provider, filesystem)
 *     state_ownership: []
 *     external_io:     [Postgres, decision model, LLM, image provider, filesystem]
 */

import { createHash } from 'node:crypto';
import type { PostgresClient } from '../postgres.js';
import type { LlmProvider } from '../llm/types.js';
import type { ImageConnectionProfile, ImageConnectionStore } from '../imageConnections/types.js';
import type { ImageGenRequest } from '../imageGen/types.js';
import type { ImageStore } from '../vision/imageStore.js';
import type { ProviderCredentialStore } from '../providerCredentials.js';
import type { LlmConnectionStore } from '../llmConnections/types.js';
import type { OrchestratorSettingsStore } from '../orchestratorSettings.js';
import {
  createDecisionModelProvider,
  createDecisionModelStore,
  type DecisionEntry,
  type DecisionModelProvider,
  type DecisionModelRow,
} from '../decisionModels/index.js';
import { runWithCallContext } from '../llm/callContext.js';
import { readRecentChatMessages } from '../chatSessions/recentMessages.js';
import { createImageGenProvider } from '../imageGen/index.js';
import { createChatThemeStore, type ChatThemeStore } from './store.js';
import { DEFINE_THEME_TOOL, CHAT_THEME_NEGATIVE, renderThemePrompt } from './prompt.js';
import type { ChatTheme, ChatThemeState } from './types.js';

export const CHAT_THEME_MAX = 24;
const RECENT_MESSAGES = 10;
const MAX_MESSAGE_CHARS = 1_500;
const MAX_STATE_CHARS = 10_000;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 60_000;

export interface ChatThemePipelineDeps {
  db: PostgresClient;
  llm: LlmProvider;
  imageConnections: ImageConnectionStore;
  imageStore: ImageStore;
  credentials: ProviderCredentialStore;
  llmConnections: LlmConnectionStore;
  settings: OrchestratorSettingsStore;
  /** Verification seams. A real caller omits all three; the store and the provider are built from
   *  the deps above. They are not a plugin API. */
  store?: ChatThemeStore;
  decisionProvider?: DecisionModelProvider;
  generateImage?: (profile: ImageConnectionProfile, request: ImageGenRequest) => Promise<string>;
}

interface TranscriptMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface ThemeDefinition {
  name: string;
  description: string;
  scene: string;
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}

function slugify(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'theme';
}

function uniqueKey(name: string, existing: readonly ChatTheme[]): string {
  const keys = new Set(existing.map((theme) => theme.themeKey));
  const base = slugify(name);
  if (!keys.has(base)) return base;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${base}-${suffix}`.slice(0, 64);
    if (!keys.has(candidate)) return candidate;
  }
  throw new Error('could not choose a unique theme key');
}

function isDefinition(value: unknown): value is ThemeDefinition {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.name === 'string' && candidate.name.trim() !== '' &&
    typeof candidate.description === 'string' && candidate.description.trim() !== '' &&
    typeof candidate.scene === 'string' && candidate.scene.trim() !== ''
  );
}

function cap(value: string, max: number): string {
  return value.trim().slice(0, max);
}

async function transcript(deps: ChatThemePipelineDeps, userId: string, chatId: string): Promise<TranscriptMessage[]> {
  const messages = await deps.db.withUserScope(userId, (session) =>
    readRecentChatMessages(session, chatId, RECENT_MESSAGES),
  );
  return messages.map((message) => ({
    role: message.role,
    content: cap(message.content, MAX_MESSAGE_CHARS),
  }));
}

async function resolveDecisionModel(
  deps: ChatThemePipelineDeps,
): Promise<DecisionModelProvider | undefined> {
  if (deps.decisionProvider) return deps.decisionProvider;
  const models = await createDecisionModelStore(deps.db).list();
  if (models.length === 0) return undefined;
  const configured = await deps.settings.get('default_decision_model_id');
  const row: DecisionModelRow | undefined = models.find((model) => model.id === configured) ?? models[0];
  if (!row) return undefined;
  return createDecisionModelProvider(
    { id: row.id, name: row.name, provider: row.provider, connectionId: row.connectionId, model: row.model },
    { credentials: deps.credentials, llmConnections: deps.llmConnections, db: deps.db, settings: deps.settings },
  );
}

/** The one choice question: unchanged / existing key / new. Only the current library is offered,
 *  capped so a long-lived chat does not pay to describe every theme on every message. */
async function decideTheme(
  provider: DecisionModelProvider,
  snapshot: ChatThemeState & { lastMessageAt: string | null },
  messages: TranscriptMessage[],
  userId: string,
  chatId: string,
): Promise<{ choice: 'unchanged' | 'new' | string }> {
  const current = snapshot.themes.find((theme) => theme.themeId === snapshot.currentThemeId);
  const recent = messages
    .map((message) => `${message.role}: ${message.content}`)
    .join('\n')
    .slice(-MAX_STATE_CHARS);

  const offered = snapshot.themes
    .filter((theme) => theme.themeId === snapshot.currentThemeId || snapshot.themes.indexOf(theme) < 8)
    .slice(0, 8);

  const criteria: Record<string, string> = {};
  if (current) {
    criteria.unchanged = 'The conversation is still in the same visual setting as the current theme.';
  }
  criteria.new = 'The conversation has moved to a genuinely different place, time of day, season, weather or emotional atmosphere that none of the listed themes describes.';
  for (const theme of offered) criteria[theme.themeKey] = theme.description;

  const result = await runWithCallContext(
    { taskId: `chat-theme:${chatId}`, kind: 'system', userId },
    () => provider.decide({
      state: {
        current_theme: current ? { name: current.name, description: current.description } : null,
        recent_messages: messages.map((message) => `${message.role}: ${message.content}`),
        recent_transcript: recent,
        known_themes: offered.map((theme) => ({
          key: theme.themeKey,
          name: theme.name,
          description: theme.description,
        })),
      } satisfies DecisionEntry,
      questions: {
        theme: {
          type: 'choice',
          instructions:
            'Choose the visual setting of this conversation. Choose unchanged unless the place, time, weather, season or emotional atmosphere has clearly moved. Choose new only for a genuinely different setting or mood, not for a new task detail. Do not infer private facts.',
          criteria,
        },
      },
    }),
  );

  const answer = result.answers.theme;
  if (!answer || answer.type !== 'choice' || typeof answer.choice !== 'string') {
    throw new Error('the decision model returned no usable theme choice');
  }
  return { choice: answer.choice };
}

async function describeTheme(
  deps: ChatThemePipelineDeps,
  messages: TranscriptMessage[],
  existing: readonly ChatTheme[],
  userId: string,
  chatId: string,
): Promise<ThemeDefinition> {
  const recent = messages
    .map((message) => `${message.role}: ${message.content}`)
    .join('\n')
    .slice(-MAX_STATE_CHARS);
  const known = existing.length
    ? `\nExisting themes (do not repeat one): ${existing.map((theme) => theme.name).join(', ')}`
    : '';

  const turn = await runWithCallContext(
    { taskId: `chat-theme:${chatId}`, kind: 'system', userId },
    () => deps.llm.complete(
      [
        {
          role: 'system',
          content:
            'You name and describe the visual setting of a conversation for a chat background. '
            + 'Pick a quiet atmosphere that fits the conversation. Describe only light, place-type and mood. '
            + 'Do not quote or paraphrase names, addresses, health, money or other private details. '
            + 'If the conversation is practical, choose an abstract setting rather than a literal scene. '
            + 'Always answer by calling define_chat_theme.',
        },
        { role: 'user', content: `Recent conversation:\n\n${recent}${known}` },
      ],
      [DEFINE_THEME_TOOL],
      { forceTool: 'define_chat_theme', temperature: 0.7 },
    ),
  );

  const call = turn.toolCalls.find((candidate) => candidate.name === 'define_chat_theme');
  if (!call) throw new Error('the describer did not call define_chat_theme');
  if (!isDefinition(call.arguments)) throw new Error('the describer returned an unexpected theme shape');

  return {
    name: cap(call.arguments.name, 80),
    description: cap(call.arguments.description, 300),
    scene: cap(call.arguments.scene, 400),
  };
}

function normaliseMime(value: string): string {
  const type = value.split(';')[0]!.trim().toLowerCase();
  return type === 'image/jpg' ? 'image/jpeg' : type;
}

async function downloadImage(url: string): Promise<{ mimeType: string; base64: string }> {
  if (url.startsWith('data:')) {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(url);
    if (!match) throw new Error('image provider returned an unreadable data URL');
    const bytes = Buffer.from(match[2]!, 'base64');
    if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error('generated image exceeded the 12 MB limit');
    return { mimeType: normaliseMime(match[1]!), base64: bytes.toString('base64') };
  }

  const res = await fetch(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`could not download the generated image (HTTP ${res.status})`);
  const mimeType = normaliseMime(res.headers.get('content-type') ?? '');
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mimeType)) {
    throw new Error(`image provider returned an unsupported type: ${mimeType || 'none'}`);
  }
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_IMAGE_BYTES) throw new Error('generated image exceeded the 12 MB limit');
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error('generated image exceeded the 12 MB limit');
  return { mimeType, base64: bytes.toString('base64') };
}

export function createChatThemePipeline(deps: ChatThemePipelineDeps) {
  const store: ChatThemeStore = deps.store ?? createChatThemeStore(deps.db);

  async function paintTheme(userId: string, _chatId: string, theme: ChatTheme): Promise<string | null> {
    try {
      const profile = await deps.imageConnections.resolveActive('background');
      if (!profile) throw new Error('no active background image connection — set one in Settings → Connections');

      const imageUrl = deps.generateImage
        ? await deps.generateImage(profile, {
            prompt: renderThemePrompt(theme.scene),
            negativePrompt: CHAT_THEME_NEGATIVE,
            model: profile.model,
            apiKey: profile.apiKey,
            baseUrl: profile.baseUrl,
            width: profile.width,
            height: profile.height,
            seed: null,
            steps: profile.samplingSteps,
            cfgScale: profile.cfgScale,
            samplerName: profile.samplerName,
          })
        : await createImageGenProvider(profile).generate({
            prompt: renderThemePrompt(theme.scene),
            negativePrompt: CHAT_THEME_NEGATIVE,
            model: profile.model,
            apiKey: profile.apiKey,
            baseUrl: profile.baseUrl,
            width: profile.width,
            height: profile.height,
            seed: null,
            steps: profile.samplingSteps,
            cfgScale: profile.cfgScale,
            samplerName: profile.samplerName,
          });

      const image = await downloadImage(imageUrl);
      const sha256 = createHash('sha256').update(Buffer.from(image.base64, 'base64')).digest('hex');
      const imagePath = await deps.imageStore.save(sha256, image.mimeType, image.base64);
      await store.markReady(userId, theme.themeId, imagePath);
      return null;
    } catch (error) {
      const message = errorMessage(error);
      await store.markFailed(userId, theme.themeId, message);
      return message;
    }
  }

  return {
    store,

    async runForChat(userId: string, chatId: string): Promise<{ processed: boolean; error: string | null }> {
      const snapshot = await store.snapshot(userId, chatId);
      if (!snapshot?.enabled) return { processed: false, error: null };

      const latest = await store.latestAssistant(userId, chatId, snapshot.lastMessageAt);
      if (!latest) return { processed: false, error: null };

      const messages = await transcript(deps, userId, chatId);
      const current = snapshot.themes.find((theme) => theme.themeId === snapshot.currentThemeId);
      let failedTheme: ChatTheme | undefined;
      let error: string | null = null;

      try {
        if (!(await deps.imageConnections.resolveActive('background'))) {
          throw new Error('no active background image connection — set one in Settings → Connections');
        }

        let choice: 'unchanged' | 'new' | string = 'new';
        if (snapshot.themes.length > 0) {
          const provider = await resolveDecisionModel(deps);
          if (!provider) throw new Error('no Decision Model is configured — add one in Settings → Connections → Decision models');
          const decision = await decideTheme(provider, { ...snapshot, lastMessageAt: snapshot.lastMessageAt }, messages, userId, chatId);
          choice = decision.choice;
        }

        if (choice === 'unchanged') {
          // A failed current theme is worth one retry: the decision says the setting is the same,
          // and the picker is still showing a "painting" or "failed" state.
          if (current && (current.status !== 'ready' || !current.imagePath)) {
            failedTheme = current;
            error = await paintTheme(userId, chatId, current);
          }
          if (error) throw new Error(error);
        } else if (choice !== 'new') {
          const existing = snapshot.themes.find((theme) => theme.themeKey === choice);
          if (!existing) throw new Error(`the decision model chose an unknown theme: ${choice}`);
          await store.setCurrent(userId, chatId, existing.themeId);
          if (existing.status !== 'ready' || !existing.imagePath) {
            failedTheme = existing;
            error = await paintTheme(userId, chatId, existing);
          }
          if (error) throw new Error(error);
        } else {
          if (snapshot.themes.length >= CHAT_THEME_MAX) {
            throw new Error(`theme library is full (${CHAT_THEME_MAX}); a new theme cannot be added`);
          }
          const definition = await describeTheme(deps, messages, snapshot.themes, userId, chatId);
          let inserted = await store.insertTheme(userId, chatId, {
            themeKey: uniqueKey(definition.name, snapshot.themes),
            ...definition,
          });
          if (!inserted) {
            // A concurrent writer took the key; pick the next one rather than overwriting it.
            inserted = await store.insertTheme(userId, chatId, {
              themeKey: uniqueKey(`${definition.name}-2`, snapshot.themes),
              ...definition,
            });
          }
          if (!inserted) throw new Error('could not store the new theme');

          await store.setCurrent(userId, chatId, inserted.themeId);
          failedTheme = inserted;
          error = await paintTheme(userId, chatId, inserted);
          if (error) throw new Error(error);
        }
      } catch (caught) {
        error = errorMessage(caught);
        if (failedTheme && !failedTheme.lastError) {
          await store.markFailed(userId, failedTheme.themeId, error);
        }
      }

      await store.recordRun(userId, chatId, latest.createdAt, error);
      return { processed: true, error };
    },

    paintTheme,
  };
}

export type ChatThemePipeline = ReturnType<typeof createChatThemePipeline>;

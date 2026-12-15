/**
 * @file orchestrator/src/server/chatThemeRoutes.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — /v1/chats/:id/theme* route family
 * @description
 * Three routes over the living-backdrop store: read the state, toggle/select, and stream the current
 * theme's image. Authentication and the resolved member arrive from chatRoutes, the same as every
 * other chat route; every store call then opens the user's own scope, so a theme id belonging to
 * another member is invisible.
 *
 * The image route streams bytes from the theme image store rather than redirecting to a provider
 * URL: Runware's CDN URLs expire, and a background that breaks later is worse than one that never
 * appears. The response is private and cacheable for an hour; the frontend fetches it as a blob
 * with its auth headers rather than putting a URL in an `<img>` the browser would request without
 * them.
 *
 * @api-declaration
 *   handleChatThemeRoutes(req, res, deps, userId, chatId, segments) — true when it handled the path
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, filesystem, HTTP response)
 *     state_ownership: []
 *     external_io:     [Postgres, filesystem, HTTP response]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ChatThemeStore } from '../io/chatThemes/store.js';
import type { ImageStore } from '../io/vision/imageStore.js';
import { decodePathSegment, readJsonBody, sendBodyReadError, sendJson } from './httpUtils.js';

export interface ChatThemeRouteDeps {
  chatThemes: ChatThemeStore;
  /** Undefined turns the image route into a 503; the picker still shows the theme name. */
  chatThemeStore?: ImageStore;
}

interface ThemeBody {
  enabled?: unknown;
  themeId?: unknown;
}

export async function handleChatThemeRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  deps: ChatThemeRouteDeps,
  userId: string,
  chatId: string,
  segments: readonly string[],
): Promise<boolean> {
  // /v1/chats/:id/theme -> ['theme']
  if (segments.length === 1 && segments[0] === 'theme') {
    if (req.method === 'GET') {
      const state = await deps.chatThemes.state(userId, chatId);
      if (!state) {
        sendJson(res, 404, { error: 'not found' });
        return true;
      }
      sendJson(res, 200, state);
      return true;
    }

    if (req.method === 'POST') {
      let raw: unknown;
      try {
        raw = await readJsonBody(req);
      } catch (err) {
        sendBodyReadError(res, err);
        return true;
      }
      const body = (typeof raw === 'object' && raw !== null ? raw : {}) as ThemeBody;
      if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
        sendJson(res, 400, { error: 'expected { enabled?: boolean, themeId?: string | null }' });
        return true;
      }
      if (body.themeId !== undefined && body.themeId !== null && typeof body.themeId !== 'string') {
        sendJson(res, 400, { error: 'expected { enabled?: boolean, themeId?: string | null }' });
        return true;
      }

      if (typeof body.themeId === 'string') {
        const theme = await deps.chatThemes.theme(userId, chatId, body.themeId);
        if (!theme) {
          sendJson(res, 404, { error: 'theme not found' });
          return true;
        }
      }

      if (typeof body.enabled === 'boolean') {
        const ok = await deps.chatThemes.setEnabled(userId, chatId, body.enabled);
        if (!ok) {
          sendJson(res, 404, { error: 'chat not found' });
          return true;
        }
      }
      if (body.themeId !== undefined) {
        const ok = await deps.chatThemes.setCurrent(userId, chatId, body.themeId as string | null);
        if (!ok) {
          sendJson(res, 404, { error: 'chat not found' });
          return true;
        }
      }

      const state = await deps.chatThemes.state(userId, chatId);
      if (!state) {
        sendJson(res, 404, { error: 'not found' });
        return true;
      }
      sendJson(res, 200, state);
      return true;
    }

    return false;
  }

  // /v1/chats/:id/themes/:themeId/image -> ['themes', '<id>', 'image']
  if (segments.length === 3 && segments[0] === 'themes' && segments[2] === 'image') {
    if (req.method !== 'GET') return false;
    if (!deps.chatThemeStore) {
      sendJson(res, 503, { error: 'theme images are not configured on this deployment' });
      return true;
    }
    const themeId = decodePathSegment(segments[1]!);
    if (themeId === undefined) {
      sendJson(res, 404, { error: 'image not found' });
      return true;
    }
    const theme = await deps.chatThemes.theme(userId, chatId, themeId);
    if (!theme?.imagePath) {
      sendJson(res, 404, { error: 'image not found' });
      return true;
    }
    try {
      const image = await deps.chatThemeStore.read(theme.imagePath);
      res.writeHead(200, {
        'content-type': image.mimeType,
        'content-length': image.bytes.byteLength,
        'cache-control': 'private, max-age=3600',
      });
      res.end(image.bytes);
    } catch {
      sendJson(res, 404, { error: 'image not found' });
    }
    return true;
  }

  return false;
}

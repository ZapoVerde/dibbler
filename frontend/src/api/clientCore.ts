/**
 * @file frontend/src/api/clientCore.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — whoami, own profile/integrations, timezone, tools, uploads, chat streaming and turn status
 * @description
 * The endpoints that answer "who am I, what can I call, and what is the current turn doing" —
 * the account-level and turn-level surface, as opposed to stored chats (clientChat.ts) or admin
 * configuration. Includes the chat-completion stream, its abort and its polling side channel,
 * plus tool invocation and attachment extraction.
 *
 * It deliberately contains no chat-history CRUD and no settings writes; those live in the family
 * modules. Response shapes are the hand-written interfaces in ./types.ts.
 *
 * @api-declaration
 * Types — WhoAmI, MeProfile, MyIntegrations
 * whoami, getMe, updateMyName, getMyIntegrations, getMyIntegrationAuthUrl,
 *   setMyNotionIntegration, disconnectMyIntegration, getTimezone
 * callTool, uploadAttachment, chatCompletionStream, abortTurn, getChatTurnStatus, listTools
 *
 * @contract
 *   assertions:
 *     purity:          impure — every function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

import { consumeChatCompletionStream, type ChatStreamCallbacks, type ChatStreamResult } from './chatStream';
import { ApiError, authHeaders, jsonRequest, parseErrorBody } from './clientHttp';
import type { ChatMessage, ChatTurnStatus, StagedAttachment, ToolCatalogEntry } from './types';

export interface WhoAmI {
  userId: string;
  /** docker-compose.yml's DIBBLER_BACKUP_CONFIGURED — false until the backup/ sidecar has real
   *  R2 credentials. Drives App.tsx's "offsite backup isn't configured" warning modal. */
  backupConfigured: boolean;
  /** Whether this member may administer the deployment — "an admin, or nobody is an admin yet"
   *  (io/users.ts, migration 0097). Decides whether the Settings page offers user management and
   *  whether the Usage page offers its Household tab. Only a display hint: the server re-checks on
   *  every admin request and every deployment-scoped request, so a stale value here can only hide a
   *  tab, never widen access. */
  isAdmin: boolean;
  /** The literal private-sections flag (users.private_sections, split off is_admin by 0097), with
   *  no "nobody flagged means everyone" rule (io/users.ts's hasPrivateSectionsIn). Decides whether
   *  the Habits and Goals workspace offers Urge and Quotes to this account on a desktop. Separate
   *  from isAdmin on purpose: granting someone admin must not also hand them another person's
   *  private sections. */
  flagged: boolean;
}

/** Am I already authenticated? With no `apiKey`, this is purely a Cloudflare Access probe
 *  (io/accessIdentity.ts) — Access attaches its header to every request reaching the origin
 *  through dibbler.example.com regardless of what this page sends, so no Authorization header is
 *  needed here for that path to succeed. Pass the stored key to resolve the 'key' auth path
 *  instead. Returns null on 401 (an expected outcome, not an error) rather than throwing. */
export async function whoami(apiKey?: string | null): Promise<WhoAmI | null> {
  const res = await fetch('/v1/whoami', { headers: authHeaders(apiKey ?? null) });
  if (res.status === 401) return null;
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return (await res.json()) as WhoAmI;
}

export interface MeProfile {
  userId: string;
  name: string;
  email: string | null;
}

/** GET /v1/me — the caller's own profile. User-scoped: the shared key or Access identity, never
 *  the admin key. This is the one Settings surface every member owns. */
export async function getMe(apiKey: string | null): Promise<MeProfile> {
  return jsonRequest<MeProfile>('/v1/me', apiKey);
}

/** PATCH /v1/me — change only the display name. The sign-in email is admin-managed because it is
 *  the Cloudflare Access mapping, not a profile preference. */
export async function updateMyName(name: string, apiKey: string | null): Promise<MeProfile> {
  return jsonRequest<MeProfile>('/v1/me', apiKey, { method: 'PATCH', body: { name } });
}

export interface MyIntegrations {
  googleAppConfigured: boolean;
  gmail: { connected: boolean; label: string | null };
  calendar: { connected: boolean; calendarId: string };
  /** The Drive add-on. The label is the linked Google account's address, never the token. */
  drive: { connected: boolean; label: string | null };
  notion: { connected: boolean; dataSourceId: string | null };
}

/** GET /v1/me/integrations — this member's own connections. Never another member's. */
export async function getMyIntegrations(apiKey: string | null): Promise<MyIntegrations> {
  return jsonRequest<MyIntegrations>('/v1/me/integrations', apiKey);
}

/** GET /v1/me/integrations/:kind/auth-url — a Google consent URL carrying a signed state that
 *  names this member, so the callback can only write this member's token. */
export async function getMyIntegrationAuthUrl(
  kind: 'gmail' | 'calendar' | 'drive',
  apiKey: string | null,
): Promise<string> {
  const body = await jsonRequest<{ url: string }>(`/v1/me/integrations/${kind}/auth-url`, apiKey);
  return body.url;
}

/** POST /v1/me/integrations/notion — the member's own internal integration token and data source. */
export async function setMyNotionIntegration(
  input: { token?: string; dataSourceId?: string },
  apiKey: string | null,
): Promise<void> {
  await jsonRequest('/v1/me/integrations/notion', apiKey, { method: 'POST', body: input });
}

/** DELETE /v1/me/integrations/:kind — disconnect only this member's grant. */
export async function disconnectMyIntegration(
  kind: 'gmail' | 'calendar' | 'drive' | 'notion',
  apiKey: string | null,
): Promise<void> {
  await jsonRequest(`/v1/me/integrations/${kind}`, apiKey, { method: 'DELETE' });
}

/** GET /v1/timezone — the workspace_timezone setting, same household-key auth as callTool/chat
 *  (not the admin-gated /v1/admin/timezone). Not a secret (principles.md §12); lets the
 *  frontend compute "today" the same way the server does for the LLM's own date context, instead
 *  of guessing from the browser's local clock or UTC. */
export async function getTimezone(apiKey: string | null): Promise<string> {
  const res = await fetch('/v1/timezone', { headers: authHeaders(apiKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  const body = (await res.json()) as { timezone: string };
  return body.timezone;
}

/** Invokes one registered tool by name — POST /v1/tools/:name, same auth and RLS scoping as chat.
 *  apiKey is null under Cloudflare Access SSO (see whoami()) — the Authorization header is simply
 *  omitted in that case. Response shapes aren't discoverable from the server (openapi.json always
 *  reports `{}`); callers supply the expected shape via the type parameter, backed by the
 *  hand-written interfaces in ./types.ts. */
export async function callTool<T>(name: string, args: unknown, apiKey: string | null): Promise<T> {
  const res = await fetch(`/v1/tools/${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { ...authHeaders(apiKey), 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<T>;
}

/** POST /v1/attachments/extract — turns a staged file into Markdown ahead of sending it in a chat
 *  turn. `content-type` is deliberately omitted: FormData needs the browser to set it itself
 *  (with the multipart boundary it generates), which only happens when this code never sets the
 *  header explicitly — every other request in this file sets 'content-type': 'application/json'
 *  and JSON.stringifies its body, but a file upload can't go through that same path. */
export async function uploadAttachment(file: File, apiKey: string | null): Promise<StagedAttachment> {
  const form = new FormData();
  form.append('file', file, file.name);
  const res = await fetch('/v1/attachments/extract', {
    method: 'POST',
    headers: authHeaders(apiKey),
    body: form,
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<StagedAttachment>;
}

/** POST /v1/chat/completions with `stream: true` — consumes the SSE reply as it is written and
 *  returns once the turn ends. chatId ties the turn to a persisted session (the server applies its
 *  params/tools, persists the user row before the model call, and stores the reply after it).
 *
 *  A 499 is the server's honest "this turn was stopped" (httpServer.ts sends it when a Stop beat the
 *  first SSE header), so it resolves as an aborted result rather than throwing: Stop is a decision,
 *  not an error banner. Every other non-ok status is an ApiError.
 *
 *  Deliberately omits `model` from the body: httpServer.ts's handleChatCompletions treats
 *  body.model as a real per-request override (`options.model ?? config.model` in the LLM
 *  adapters) — it exists for Open WebUI's own model dropdown, which sends a real model id from
 *  GET /v1/models. This client used to hardcode the literal string "dibbler" here, which was
 *  harmless before that override plumbing existed but became a hard failure once it did — every
 *  request told the real provider (DeepSeek/OpenRouter) to use a model literally named
 *  "dibbler", which doesn't exist, and it rejected every single message. Omitting it here falls
 *  back to the chat session's own params.model if set, else the active connection's configured
 *  default — never a fake label.
 *
 *  images never goes through POST /v1/attachments/extract (there's nothing to extract) — the
 *  caller base64-encodes them client-side; only {mimeType, base64} travels over the wire, matching
 *  orchestrator/src/server/openai.ts's IncomingImage shape exactly (no filename/preview data,
 *  unlike attachments). A non-vision-capable active connection makes the whole request fail with a
 *  422 server-side (httpServer.ts) rather than silently dropping the image. */
export async function chatCompletionStream(
  messages: ChatMessage[],
  apiKey: string | null,
  chatId?: string,
  attachments?: StagedAttachment[],
  images?: { mimeType: string; base64: string; thumbnail?: { mimeType: string; base64: string } }[],
  callbacks?: ChatStreamCallbacks,
): Promise<ChatStreamResult> {
  const res = await fetch('/v1/chat/completions', {
    method: 'POST',
    headers: {
      ...authHeaders(apiKey),
      'content-type': 'application/json',
      accept: 'text/event-stream',
    },
    body: JSON.stringify({
      messages,
      stream: true,
      ...(chatId ? { chat_id: chatId } : {}),
      ...(attachments?.length ? { attachments } : {}),
      ...(images?.length ? { images } : {}),
    }),
  });
  if (!res.ok) {
    if (res.status === 499) return { content: '', reasoning: '', aborted: true };
    throw new ApiError(res.status, await parseErrorBody(res));
  }
  return consumeChatCompletionStream(res, callbacks);
}

/** POST /v1/chat/abort — the Stop button. Resolves true when a turn was actually stopped and false
 *  on 404, which is the entirely benign "it finished before the Stop arrived" race (handleChatAbort
 *  .ts). Any other status is an ApiError; a caller may still choose to ignore it, since the stream's
 *  own end is what ultimately closes the turn. */
export async function abortTurn(chatId: string, apiKey: string | null): Promise<boolean> {
  const res = await fetch('/v1/chat/abort', {
    method: 'POST',
    headers: { ...authHeaders(apiKey), 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId }),
  });
  if (res.ok) return true;
  if (res.status === 404) return false;
  throw new ApiError(res.status, await parseErrorBody(res));
}

/** GET /v1/chat/status — polled by ChatView while a turn is in flight. `status` is the tool the
 *  server's loop is currently running (null when none is), and `active` says whether the turn is
 *  still open at all. The live SSE content is the primary source of what to show; this is the
 *  side channel for the gap before the first token and between tool rounds. A failed poll is
 *  benign (the stream itself will report a real failure), so it resolves as an empty status. */
export async function getChatTurnStatus(chatId: string, apiKey: string | null): Promise<ChatTurnStatus> {
  const res = await fetch(`/v1/chat/status?chat_id=${encodeURIComponent(chatId)}`, { headers: authHeaders(apiKey) });
  if (!res.ok) return { status: null, active: false, downloads: [] };
  const body = (await res.json()) as Partial<ChatTurnStatus>;
  return {
    status: body.status ?? null,
    active: body.active === true,
    downloads: Array.isArray(body.downloads) ? body.downloads.filter((id) => typeof id === 'string') : [],
  };
}

/** Registered tools with the metadata the per-chat picker needs: domain (for grouping) and
 *  defaultEnabled (the everyday set a new chat starts with). Everything else is still loadable
 *  by the assistant through list_tools/load_tools; the checklist is the hard allow-list. */
export async function listTools(apiKey: string | null): Promise<ToolCatalogEntry[]> {
  const body = await jsonRequest<{ tools: ToolCatalogEntry[] }>('/v1/tools', apiKey);
  return body.tools;
}

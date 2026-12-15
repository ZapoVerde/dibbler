/**
 * @file orchestrator/src/io/gmail/client.ts
 * @stamp 2026-12-11
 * @architectural-role IO Wrapper — the Gmail client's REST methods
 * @description
 * The GmailClient implementation, moved verbatim out of io/gmail.ts when that file outgrew the
 * §10 budget. Each method is a thin REST call through transport.ts plus a pure mapping through
 * model.ts; the only state it owns is the per-instance label-name → label-id cache, because
 * Gmail's label list is stable enough to read once per client and `ensureLabel` must not race
 * itself into creating duplicates.
 *
 * Gmail's messages.list only returns ids. Each summary therefore costs one metadata-format get;
 * maxResults is capped at 20 for the chat tool so a chatty model cannot turn one tool call into
 * hundreds of API requests. The sync search keeps its own 500 cap for internal reconcile work.
 * Message bodies are truncated by model.ts before they reach the model.
 *
 * The access token and refresh live in transport.ts; this module never sees the credentials.
 *
 * @api-declaration
 * createGmailClient(config) -> GmailClient | undefined — undefined unless client id/secret/refresh
 *   token are all given
 *   .getProfile() -> { emailAddress } — the authenticated mailbox's address
 *   .searchMessages(query, maxResults?) -> GmailMessageSummary[] — chat search, capped at 20
 *   .searchMessagesForSync(query, maxResults?) -> GmailMessageSummary[] — sync search, capped at 500
 *   .getMessage(messageId) -> GmailMessage — headers, text body (truncated), attachment metadata
 *   .getAttachment(messageId, attachmentId) -> Buffer — one attachment's raw bytes
 *   .modifyMessageLabels(messageId, addLabelIds, removeLabelIds) -> void
 *   .findLabelId(name) / .ensureLabel(name) -> string | undefined / string — cached label ids
 *
 * @contract
 *   assertions:
 *     purity:          impure (network calls through the transport)
 *     state_ownership: [the per-instance label-name → label-id cache]
 *     external_io:     [the Gmail API, through transport.ts]
 */

import { log } from '../logger.js';
import { extractBody, getHeader, toSummary } from './model.js';
import type { RawGmailMessage } from './model.js';
import { createGmailTransport, mapWithConcurrency } from './transport.js';
import type { GmailClient, GmailClientConfig, GmailMessage, GmailMessageSummary } from './types.js';

const DEFAULT_MAX_RESULTS = 10;
const MAX_RESULTS_CAP = 20;

export function createGmailClient(config: Partial<GmailClientConfig>): GmailClient | undefined {
  if (!config.clientId || !config.clientSecret || !config.refreshToken) {
    log.info('Gmail not configured (client id/secret/refresh token not all resolved) — email tools disabled');
    return undefined;
  }
  const { apiFetch } = createGmailTransport({
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    refreshToken: config.refreshToken,
  });

  const labelIdsByName = new Map<string, string>();

  return {
    async getProfile(): Promise<{ emailAddress: string }> {
      const payload = (await (await apiFetch('/profile')).json()) as { emailAddress?: string };
      return { emailAddress: payload.emailAddress ?? '' };
    },

    async searchMessages(query: string, maxResults?: number): Promise<GmailMessageSummary[]> {
      const requested = Number.isFinite(maxResults) ? Math.trunc(maxResults as number) : DEFAULT_MAX_RESULTS;
      const max = Math.min(Math.max(requested, 1), MAX_RESULTS_CAP);
      const params = new URLSearchParams({ q: query, maxResults: String(max) });

      const listed = (await (await apiFetch(`/messages?${params.toString()}`)).json()) as {
        messages?: Array<{ id: string; threadId: string }>;
      };
      const ids = listed.messages ?? [];

      // One metadata fetch per id is Gmail's own shape — messages.list returns no headers.
      return mapWithConcurrency(ids, 5, async (message) => {
        const metadata = new URLSearchParams({ format: 'metadata' });
        for (const header of ['From', 'To', 'Subject', 'Date']) metadata.append('metadataHeaders', header);
        const raw = (await (await apiFetch(`/messages/${encodeURIComponent(message.id)}?${metadata.toString()}`)).json()) as RawGmailMessage;
        return toSummary(raw);
      });
    },

    async searchMessagesForSync(query: string, maxResults = 200): Promise<GmailMessageSummary[]> {
      const max = Math.min(Math.max(Math.trunc(maxResults), 1), 500);
      const params = new URLSearchParams({ q: query, maxResults: String(max) });
      const listed = (await (await apiFetch(`/messages?${params.toString()}`)).json()) as {
        messages?: Array<{ id: string; threadId: string }>;
      };
      const ids = listed.messages ?? [];
      return mapWithConcurrency(ids, 5, async (message) => {
        const metadata = new URLSearchParams({ format: 'metadata' });
        for (const header of ['From', 'To', 'Subject', 'Date']) metadata.append('metadataHeaders', header);
        const raw = (await (await apiFetch(`/messages/${encodeURIComponent(message.id)}?${metadata.toString()}`)).json()) as RawGmailMessage;
        return toSummary(raw);
      });
    },

    async getMessage(messageId: string): Promise<GmailMessage> {
      const raw = (await (await apiFetch(`/messages/${encodeURIComponent(messageId)}?format=full`)).json()) as RawGmailMessage;
      const summary = toSummary(raw);
      const { body, attachments } = extractBody(raw.payload);
      return {
        ...summary,
        cc: getHeader(raw.payload?.headers, 'Cc'),
        body: body || summary.snippet,
        attachments,
      };
    },

    async getAttachment(messageId: string, attachmentId: string): Promise<Buffer> {
      const payload = (await (
        await apiFetch(
          `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
        )
      ).json()) as { size?: number; data?: string };
      if (!payload.data) {
        // Gmail returns an empty body for an attachment that has been deleted or for a part whose
        // bytes are inline in the message payload (no attachmentId). Either way there is nothing to
        // decode, and a silent empty Buffer would look like an empty document.
        throw new Error('Gmail returned no attachment data — the attachment may no longer exist');
      }
      const bytes = Buffer.from(payload.data, 'base64url');
      log.info('downloaded a Gmail attachment', {
        messageId,
        attachmentId,
        declaredBytes: payload.size,
        bytes: bytes.length,
      });
      return bytes;
    },

    async modifyMessageLabels(messageId: string, addLabelIds: string[], removeLabelIds: string[]): Promise<void> {
      await apiFetch(`/messages/${encodeURIComponent(messageId)}/modify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ addLabelIds, removeLabelIds }),
      });
    },

    async findLabelId(name: string): Promise<string | undefined> {
      const cached = labelIdsByName.get(name);
      if (cached) return cached;
      const payload = (await (await apiFetch('/labels?fields=labels(id,name)')).json()) as {
        labels?: Array<{ id?: string; name?: string }>;
      };
      for (const label of payload.labels ?? []) {
        if (label.id && label.name) labelIdsByName.set(label.name, label.id);
      }
      return labelIdsByName.get(name);
    },

    async ensureLabel(name: string): Promise<string> {
      const existing = await this.findLabelId(name);
      if (existing) return existing;
      const created = (await (
        await apiFetch('/labels', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name, labelListVisibility: 'labelShow', messageListVisibility: 'show' }),
        })
      ).json()) as { id?: string };
      if (!created.id) throw new Error(`Gmail did not return an id for the new label "${name}"`);
      labelIdsByName.set(name, created.id);
      return created.id;
    },
  };
}

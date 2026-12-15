/**
 * @file frontend/src/api/clientWhatsapp.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — the caller's own WhatsApp link status
 * @description
 * The /v1/me/whatsapp family: read the current link, link a phone number, disconnect it. User
 * scoped like the rest of /v1/me; the bridge itself is server-side.
 *
 * @api-declaration
 * getWhatsappStatus, linkWhatsapp, disconnectWhatsapp
 *
 * @contract
 *   assertions:
 *     purity:          impure — every function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

import { jsonRequest } from './clientHttp';
import type { WhatsappLinkResult, WhatsappStatus } from './types';

export function getWhatsappStatus(apiKey: string | null): Promise<WhatsappStatus> {
  return jsonRequest<WhatsappStatus>('/v1/me/whatsapp', apiKey);
}

export function linkWhatsapp(phoneNumber: string, apiKey: string | null): Promise<WhatsappLinkResult> {
  return jsonRequest<WhatsappLinkResult>('/v1/me/whatsapp/link', apiKey, {
    method: 'POST',
    body: { phone_number: phoneNumber },
  });
}

export function disconnectWhatsapp(apiKey: string | null): Promise<WhatsappStatus> {
  return jsonRequest<WhatsappStatus>('/v1/me/whatsapp', apiKey, { method: 'DELETE' });
}

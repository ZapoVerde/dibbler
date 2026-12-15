/**
 * @file frontend/src/components/settings/WhatsappSettingsPanel.tsx
 * @stamp 2026-11-08
 * @architectural-role Stateful Owner — this member's WhatsApp connection
 * @description
 * Onboarding lives here, not in a terminal. The member enters their number, gets an eight-character
 * pairing code, and types it on the phone via WhatsApp → Settings → Linked devices → Link a device
 * → Link with phone number instead. The panel polls the server while linking and flips to the
 * connected state when the bridge reports the session open.
 *
 * The server never reports another member's session and the panel never asks for one; the status
 * route is user-scoped. Only the shape of *this* member's session is rendered.
 *
 * @api-declaration WhatsappSettingsPanel — props: apiKey.
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client, interval)
 *     state_ownership: [status, phone draft, pairing code, busy/message/error]
 *     external_io:     [HTTP]
 */
import { useEffect, useState } from 'react';
import { ApiError, disconnectWhatsapp, getWhatsappStatus, linkWhatsapp } from '../../api/client';
import type { WhatsappStatus } from '../../api/types';
import { Button, Input } from '../../ui';

interface WhatsappSettingsPanelProps {
  apiKey: string | null;
}

const POLL_MS = 3000;

function stateLabel(status: WhatsappStatus | null): string {
  if (!status) return 'Loading…';
  switch (status.state) {
    case 'connected':
      return 'Connected';
    case 'linking':
      return 'Waiting for the code on your phone';
    case 'logged_out':
      return 'Logged out — connect again';
    case 'unavailable':
      return 'Unavailable';
    default:
      return 'Not connected';
  }
}

export default function WhatsappSettingsPanel({ apiKey }: WhatsappSettingsPanelProps) {
  const [status, setStatus] = useState<WhatsappStatus | null>(null);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function load(): Promise<void> {
    try {
      const next = await getWhatsappStatus(apiKey);
      setStatus(next);
      if (next.pairingCode) {
        setCode(next.pairingCode);
        setExpiresAt(next.expiresAt);
      }
      if (next.state === 'connected' || next.state === 'disconnected' || next.state === 'logged_out') {
        setCode(null);
        setExpiresAt(null);
      }
      setError('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load the WhatsApp connection');
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey]);

  // Poll only while a link is in flight; a connected or idle session needs no interval.
  useEffect(() => {
    if (status?.state !== 'linking') return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status?.state, apiKey]);

  async function requestCode(): Promise<void> {
    const value = phone.trim();
    if (!value) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const result = await linkWhatsapp(value, apiKey);
      setCode(result.code);
      setExpiresAt(result.expiresAt);
      setMessage('Enter this code on your phone.');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to start the WhatsApp link');
    } finally {
      setBusy(false);
    }
  }

  async function disconnect(): Promise<void> {
    setBusy(true);
    setMessage('');
    setError('');
    try {
      setStatus(await disconnectWhatsapp(apiKey));
      setCode(null);
      setExpiresAt(null);
      setMessage('WhatsApp disconnected for this account.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to disconnect WhatsApp');
    } finally {
      setBusy(false);
    }
  }

  const unavailable = status?.state === 'unavailable';

  return (
    <fieldset>
      <legend>WhatsApp</legend>
      <p className="settings-intro">
        Archive your own WhatsApp messages so chat can search past conversations, addresses,
        amounts and receipts. Read-only: Dibbler never sends messages, never marks chats read,
        and other workspace members cannot see your archive or your connection status.
      </p>

      {unavailable && (
        <div className="status">
          {status?.reason ?? 'The WhatsApp bridge is not configured on this deployment.'}
        </div>
      )}

      {!unavailable && (
        <div className="status">
          {stateLabel(status)}
          {status?.state === 'connected' && status.linkedJid && (
            <>
              {' '}
              — <strong>{status.linkedJid.split('@')[0]}</strong>
              {status.lastSeen ? `, last seen ${new Date(status.lastSeen).toLocaleString()}` : ''}
            </>
          )}
        </div>
      )}

      {code && status?.state !== 'connected' && (
        <div className="status">
          <p>
            On your phone: <strong>WhatsApp → Settings → Linked devices → Link a device → Link with
            phone number instead</strong>, then enter:
          </p>
          <p style={{ fontSize: '1.4rem', letterSpacing: '0.15em', fontFamily: 'monospace' }}>
            {code}
          </p>
          {expiresAt && <p>This code expires {new Date(expiresAt).toLocaleTimeString()}.</p>}
        </div>
      )}

      {!unavailable && status?.state !== 'connected' && (
        <>
          <label>
            Phone number with country code
            <br />
            <Input
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              placeholder="61412345678"
              inputMode="tel"
              autoComplete="tel"
            />
          </label>
          <br />
          <Button onClick={requestCode} disabled={busy || !phone.trim()}>
            {busy ? 'Requesting…' : code ? 'Request a new code' : 'Connect WhatsApp'}
          </Button>
        </>
      )}

      {!unavailable && status?.state === 'connected' && (
        <Button onClick={disconnect} disabled={busy}>
          Disconnect
        </Button>
      )}

      {message && <div className="status">{message}</div>}
      {error && <div className="error-banner">{error}</div>}
    </fieldset>
  );
}

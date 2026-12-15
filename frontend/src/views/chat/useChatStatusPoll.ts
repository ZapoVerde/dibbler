/**
 * @file frontend/src/views/chat/useChatStatusPoll.ts
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — the in-flight turn's tool-status poll and download notices
 * @description
 * Owns the one interval that asks GET /v1/chat/status what the running tool is doing, the status
 * label it paints, and the IRC files that poll discovers. The file hand-off reuses the IRC page's
 * download path and remembers ids already saved so a repeated tick cannot save twice. It is lifted
 * from ChatView without changing the poll's call sites; useChatSession still decides when to start
 * and stop it.
 *
 * @api-declaration
 * useChatStatusPoll({ apiKey }) — turnStatus/setTurnStatus, downloadNotice/setDownloadNotice, the
 *   poll ref, stopStatusPoll(), startStatusPoll(chatId), pollStatus(chatId, entry).
 *
 * @contract
 *   assertions:
 *     purity:          impure (interval timer, status HTTP, device downloads)
 *     state_ownership: [turnStatus, downloadNotice, savedDownloadIds, the status-poll interval ref]
 *     external_io:     [GET /v1/chat/status, IRC download save]
 */

import { useRef, useState } from 'react';
import { getChatTurnStatus } from '../../api/client';
import { saveIrcDownloadToDevice } from '../../lib/saveDownload';

interface UseChatStatusPollArgs {
  apiKey: string | null;
}

export function useChatStatusPoll({ apiKey }: UseChatStatusPollArgs) {
  // What runTurn's currently running tool is doing, polled from GET /v1/chat/status while a turn is
  // in flight (client.ts's getChatTurnStatus) — shown only before the first live token arrives.
  const [turnStatus, setTurnStatus] = useState<string | null>(null);
  // IRC files this turn's tools saved on the server. A tool result never reaches the browser, so
  // the status side channel carries the ids and this view hands each one to the device the moment
  // it appears — the same outcome as the IRC page's Download button. Ids already saved are tracked
  // in a ref so a repeated poll cannot save the same file twice.
  const [downloadNotice, setDownloadNotice] = useState('');
  const savedDownloadIds = useRef(new Set<string>());
  // The single in-flight status poll, if any — kept in a ref so every exit path (turn end, chat
  // switch, unmount) can cancel it without relying on a stale closure.
  const statusPollRef = useRef<{ timer: number; cancelled: boolean } | null>(null);

  function stopStatusPoll() {
    if (!statusPollRef.current) return;
    window.clearInterval(statusPollRef.current.timer);
    statusPollRef.current.cancelled = true;
    statusPollRef.current = null;
  }

  function startStatusPoll(turnChatId: string) {
    stopStatusPoll();
    const entry = { timer: 0, cancelled: false };
    entry.timer = window.setInterval(() => {
      void pollStatus(turnChatId, entry);
    }, 1000);
    // One immediately as well: a short turn can finish before the first tick, and the final label
    // and its downloads are worth showing straight away.
    void pollStatus(turnChatId, entry);
    statusPollRef.current = entry;
  }

  function pollStatus(turnChatId: string, entry: { timer: number; cancelled: boolean }) {
    return getChatTurnStatus(turnChatId, apiKey)
      .then(({ status, downloads }) => {
        if (entry.cancelled) return;
        setTurnStatus(status);
        for (const id of downloads ?? []) {
          // A file that just landed on the server is one this turn was asked for, so it goes to
          // the device without a second click — the same behaviour as the IRC page's Download.
          if (savedDownloadIds.current.has(id)) continue;
          savedDownloadIds.current.add(id);
          void saveIrcDownloadToDevice(id, apiKey).then((outcome) => {
            if (outcome.ok) setDownloadNotice(`Saved "${outcome.filename}" to your device.`);
            else if (outcome.missing) setDownloadNotice('A downloaded file expired before it could be saved.');
            else setDownloadNotice(`Could not save a downloaded file: ${outcome.error}`);
          });
        }
      })
      .catch(() => {
        // A failed poll is not a turn failure; the stream itself carries the outcome.
      });
  }

  return {
    turnStatus,
    setTurnStatus,
    downloadNotice,
    setDownloadNotice,
    statusPollRef,
    stopStatusPoll,
    startStatusPoll,
    pollStatus,
  };
}

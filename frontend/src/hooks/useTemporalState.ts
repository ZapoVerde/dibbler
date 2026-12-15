/**
 * @file frontend/src/hooks/useTemporalState.ts
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — polls and is the sole owner of the temporal state it returns
 * @description
 * The one place the browser keeps the workspace's temporal state: running, completed and cancelled
 * timers, upcoming alarms, and recently fired alarms. Dibbler has no server-to-client push channel
 * (the only SSE is an in-flight chat completion), so this polls `list_temporal_state` every five
 * seconds through the existing generic `POST /v1/tools/:name` route rather than a bespoke endpoint.
 * Five seconds is frequent enough that a completed timer feels prompt without hammering the server.
 *
 * Callers render the latest snapshot and may force an immediate re-poll through `refresh` — used
 * after an action such as cancelling a timer. A failed poll deliberately keeps the last-known state
 * on screen instead of clearing it, so a transient network blip never wipes a running timer's
 * countdown out from under the user. The visible per-second countdown between polls is TimerStrip's
 * own rendering clock, not state this hook owns.
 *
 * @api-declaration
 *   useTemporalState(apiKey) — subscribes to the temporal state and returns `{ state, refresh }`;
 *     `state` is the latest TemporalState snapshot (empty before the first successful poll), and
 *     `refresh()` forces an immediate re-poll.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state, a polling interval, and calls the tool API)
 *     state_ownership: [the current TemporalState (running/completed/cancelled timers and upcoming/recently-fired alarms) returned to callers]
 *     external_io:     [POST /v1/tools/list_temporal_state via api/client's callTool; setInterval/clearInterval]
 */
import { useEffect, useState } from 'react';
import { callTool } from '../api/client';
import type { TemporalState } from '../api/types';

// Dibbler has no server->client push channel (the only SSE is for an in-flight chat completion),
// so this polls list_temporal_state the same way TodayAgenda.tsx polls get_calendar_schedule —
// via the existing generic POST /v1/tools/:name route, not a bespoke endpoint. 5s is frequent
// enough that a timer finishing feels prompt without hammering the server; the visible countdown
// itself ticks locally every second between polls (TimerStrip.tsx), not from this hook.
const POLL_INTERVAL_MS = 5_000;

const EMPTY_STATE: TemporalState = { running: [], completed: [], cancelled: [], upcomingAlarms: [], recentlyFiredAlarms: [] };

export function useTemporalState(apiKey: string | null) {
  const [state, setState] = useState<TemporalState>(EMPTY_STATE);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;

    const poll = () => {
      callTool<TemporalState>('list_temporal_state', {}, apiKey)
        .then((result) => {
          if (!cancelled) setState(result);
        })
        .catch(() => {
          // Best-effort: a failed poll leaves the last-known state on screen rather than clearing
          // a running timer's countdown out from under the user over a transient network blip.
        });
    };

    poll();
    const interval = setInterval(poll, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [apiKey, refreshKey]);

  return { state, refresh: () => setRefreshKey((k) => k + 1) };
}

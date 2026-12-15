/**
 * @file frontend/src/components/temporal/TimerStrip.tsx
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — ticks the countdown clock and fires the cancel action; owns no domain data
 * @description
 * The minimal, always-visible countdown banner for running timers. It reads the temporal state from
 * `useTemporalState` (which owns it and polls every five seconds), advances its own display clock
 * once a second so the countdown moves smoothly between polls, and sends `cancel_timer` when a
 * timer's dismiss button is pressed. It renders nothing when no timer is running, following the
 * same "don't take up space with nothing to show" convention as TodayAgenda.
 *
 * It deliberately does not own the timers or their state: the hook is the sole owner, and this
 * wrapper only draws the latest snapshot and applies the one action the banner offers. The clock is
 * the rendering's own business, so it lives here rather than in the owner. A failed cancel is
 * best-effort and silent — the timer keeps running until the user retries or it completes on its
 * own. Formatting the remaining time is pure and lives in `timerStripFormat.ts`.
 *
 * @api-declaration
 *   Default export TimerStrip({ apiKey }) — subscribes to the temporal state, renders one row per
 *     running timer with its live countdown and a cancel button, and returns null when none run.
 *
 * @contract
 *   assertions:
 *     purity:          impure (local once-a-second display clock, setInterval, and calls the tool API)
 *     state_ownership: []
 *     external_io:     [POST /v1/tools/cancel_timer via api/client's callTool; setInterval/clearInterval]
 */
import { useEffect, useState } from 'react';
import { callTool } from '../../api/client';
import type { ActiveTimer } from '../../api/types';
import { useTemporalState } from '../../hooks/useTemporalState';
import { Button } from '../../ui';
import { formatRemaining } from './timerStripFormat';
import './TimerStrip.css';

interface TimerStripProps {
  apiKey: string | null;
}

// Minimal, always-visible countdown banner — no push channel exists (useTemporalState.ts polls
// every 5s), so the displayed time ticks locally every second between polls rather than jumping
// in 5s increments. Renders nothing when no timer is running, same "don't take up space when
// there's nothing to show" convention as TodayAgenda.tsx.
export default function TimerStrip({ apiKey }: TimerStripProps) {
  const { state, refresh } = useTemporalState(apiKey);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (state.running.length === 0) return;
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [state.running.length]);

  if (state.running.length === 0) return null;

  const cancelTimer = (timer: ActiveTimer) => {
    callTool('cancel_timer', { timerId: timer.timerId }, apiKey)
      .then(refresh)
      .catch(() => {
        // Best-effort — a failed cancel just leaves the timer running; the user can retry.
      });
  };

  return (
    <div className="timer-strip">
      {state.running.map((timer) => (
        <div key={timer.timerId} className="timer-strip-item">
          <span className="timer-strip-label">{timer.label}</span>
          <span className="timer-strip-remaining">{formatRemaining(timer.endAt, nowMs)}</span>
          <Button
            variant="icon-danger"
            size="sm"
            className="timer-strip-cancel"
            title="Cancel timer"
            onClick={() => cancelTimer(timer)}
          >
            &times;
          </Button>
        </div>
      ))}
    </div>
  );
}

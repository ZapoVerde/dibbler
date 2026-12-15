/**
 * @file plugins/temporal/src/index.ts
 * @stamp 2026-07-29
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * The contract orchestrator/pluginLoader.ts expects (same as calendar/lists): an `info` object,
 * an async `registerTools`, and `startBackgroundJobs`. Unlike calendar/lists' background jobs
 * (external feed polling, best-effort/optional), both poll loops here are unconditional —
 * active_timers/scheduled_jobs are native tables, nothing to resolve a credential for first.
 * schedule_routine closes over deps.settings to default a new alarm's timezone to
 * workspace_timezone, same pattern date_math (plugins/math-utils) and get_calendar_schedule use.
 *
 * jobPoll.ts's alarm loop is the one exception that does resolve a credential first: ntfy_topic,
 * the same one plugins/notifications' own registerTools resolves to decide whether to offer
 * send_push_notification at all. Resolved independently here (not imported from that plugin —
 * a plugin depends on @dibbler/orchestrator, never on another plugin, same as this file's own
 * doc for @dibbler/orchestrator/ntfy-provider explains) so a fired alarm can still deliver even
 * in the (currently impossible, but not structurally prevented) case that plugin load order ever
 * changes. A missing topic just means jobPoll.ts advances alarm state without ever delivering
 * anything — same "not sent, cleanly observable" shape as the tool's own live check.
 *
 * @api-declaration
 * info — plugin identity
 * registerTools(deps) — returns [set_timer, cancel_timer, list_temporal_state, schedule_routine]
 * startBackgroundJobs(deps) — starts the active_timers poll loop (timerPoll.ts) and the
 *   scheduled_jobs alarm poll loop (jobPoll.ts), and returns one stop function. The alarm loop
 *   resolves ntfy_topic on every tick, so rotating it applies without a restart.
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs tools that do IO; resolves a credential per tick; starts two background poll timers)
 *     state_ownership: [the active_timers poll timer and the scheduled_jobs poll timer]
 *     external_io:     [Postgres, via deps.credentials]
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { createNtfyProvider } from '@dibbler/orchestrator/ntfy-provider';
import { createSetTimerTool } from './setTimerTool.js';
import { createCancelTimerTool } from './cancelTimerTool.js';
import { createListTemporalStateTool } from './listTemporalStateTool.js';
import { createScheduleRoutineTool } from './scheduleRoutineTool.js';
import { startTimerPollLoop } from './timerPoll.js';
import { startJobPollLoop } from './jobPoll.js';

export const info = {
  id: 'temporal',
  name: 'Temporal',
  description: 'Focus timers and alarms: server-side countdowns and reminders that survive a restart.',
  version: '1.0.0',
  // `ntfy_topic` is declared by plugins/notifications, not here — but an alarm that cannot push is
  // not an alarm, so this package is a consumer of it. Declared so purging Notifications keeps the
  // value while Temporal is installed (db/migrations/0125_key_consumers.sql).
  config: [],
  consumes: [{ kind: 'credential', name: 'ntfy_topic' }],
  // The PluginInfo contract this package was written against. The loader refuses a package
  // whose declared apiVersion the host does not implement, with a message naming the field.
  apiVersion: '1',
};

export async function registerTools(deps: PluginDeps): Promise<RegisteredTool[]> {
  return [createSetTimerTool(), createCancelTimerTool(), createListTemporalStateTool(), createScheduleRoutineTool(deps.settings)];
}

export async function startBackgroundJobs(deps: PluginDeps): Promise<() => void> {
  const stopTimers = startTimerPollLoop(deps.db);
  const stopJobs = startJobPollLoop(
    deps.db,
    async () => {
      const topic = await deps.secrets.resolve('ntfy_topic', process.env.DIBBLER_NTFY_TOPIC);
      return topic ? createNtfyProvider(topic) : undefined;
    },
    deps.settings,
  );

  return () => {
    stopTimers();
    stopJobs();
  };
}

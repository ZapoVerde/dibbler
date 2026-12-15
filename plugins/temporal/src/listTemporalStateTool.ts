/**
 * @file plugins/temporal/src/listTemporalStateTool.ts
 * @stamp 2026-11-25
 * @architectural-role IO Wrapper — the list_temporal_state RegisteredTool
 * @description
 * Returns the requesting user's own timers and alarm-classification scheduled jobs (both
 * RLS-scoped: db/migrations/0031_active_timers.sql, 0032_scheduled_jobs.sql), grouped by status —
 * every currently `running` timer plus any that finished or were cancelled within the last hour
 * (enough recent history to answer "did my timer go off?" without this becoming an unbounded
 * log), and every active alarm plus any alarm that fired within the last hour.
 *
 * Each alarm now carries its own last_outcome/last_output/retry_at, which is what makes "my 7am
 * briefing stopped on Tuesday" answerable from the client instead of from orchestrator.log. A job
 * the scheduler paused after repeated failures appears here too — it is not 'active', so it would
 * otherwise vanish from the only list a person can see, which reads exactly like "someone deleted
 * it".
 *
 * `classification = 'agent_routine'` jobs are still excluded: they run inside their own chat, where
 * their transcript and the Usage view already report them, and this tool's contract is the
 * workspace's timers and alarms.
 *
 * @api-declaration
 * createListTemporalStateTool() — returns the list_temporal_state RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

interface TimerRow {
  timer_id: string;
  label: string;
  duration_seconds: number;
  end_at: string;
  status: string;
}

interface AlarmRow {
  job_id: string;
  title: string;
  schedule_kind: string;
  time_of_day: string | null;
  cron_expression: string | null;
  interval_seconds: number | null;
  timezone: string;
  status: string;
  next_run_at: string;
  last_run_at: string | null;
  last_outcome: string | null;
  last_output: string | null;
  retry_at: string | null;
  expires_at: string | null;
  run_count: number;
}

export function createListTemporalStateTool(): RegisteredTool {
  return {
    definition: {
      name: 'list_temporal_state',
      description:
        "List the requesting user's active timers and alarms — plus any that recently completed, fired, failed, or were cancelled — " +
        'including why the last run did or did not happen.',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    handler: async (_args, ctx) => {
      const timerRows = await ctx.db.query<TimerRow>(
        `select timer_id, label, duration_seconds, end_at, status from active_timers
         where status = 'running' or updated_at > now() - interval '1 hour'
         order by end_at asc`,
      );
      const timers = timerRows.map((r) => ({
        timerId: r.timer_id,
        label: r.label,
        durationSeconds: r.duration_seconds,
        endAt: r.end_at,
        status: r.status,
      }));

      const alarmRows = await ctx.db.query<AlarmRow>(
        `select job_id, title, schedule_kind, time_of_day, cron_expression, interval_seconds, timezone, status,
                next_run_at, last_run_at, last_outcome, last_output, retry_at, expires_at, run_count
           from scheduled_jobs
          where classification = 'alarm'
            and (status in ('active', 'paused') or updated_at > now() - interval '1 hour')
          order by next_run_at asc`,
      );
      const alarms = alarmRows.map((r) => ({
        jobId: r.job_id,
        title: r.title,
        scheduleKind: r.schedule_kind,
        timeOfDay: r.time_of_day,
        cronExpression: r.cron_expression,
        intervalSeconds: r.interval_seconds,
        timezone: r.timezone,
        status: r.status,
        nextRunAt: r.next_run_at,
        lastRunAt: r.last_run_at,
        lastOutcome: r.last_outcome,
        lastOutput: r.last_output,
        retryAt: r.retry_at,
        expiresAt: r.expires_at,
        runCount: r.run_count,
      }));

      return {
        running: timers.filter((t) => t.status === 'running'),
        completed: timers.filter((t) => t.status === 'completed'),
        cancelled: timers.filter((t) => t.status === 'cancelled'),
        upcomingAlarms: alarms.filter((a) => a.status === 'active' || a.status === 'paused'),
        recentlyFiredAlarms: alarms.filter((a) => a.status !== 'active' && a.status !== 'paused'),
      };
    },
  };
}

/**
 * @file frontend/src/api/types/temporal.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — hand-written response shapes for timers and scheduled routines
 * @description
 * The wire shapes for the temporal plugin: one timer, one scheduled alarm, and the grouped
 * state list_temporal_state returns. A timer's status and an alarm's job status are separate
 * vocabularies because they are separate rows server-side.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * TimerStatus, ActiveTimer — a timer's state and its row
 * ScheduledJobStatus, ScheduleKind, JobOutcome, ScheduledAlarm — a scheduled job's state, its
 *   schedule shape, why it last ran or did not, and its row
 * TemporalState — the grouped running/completed/cancelled timers and upcoming/recent alarms
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

// plugins/temporal/src/{setTimerTool,listTemporalStateTool}.ts's return shape
export type TimerStatus = 'running' | 'completed' | 'cancelled';

export interface ActiveTimer {
  timerId: string;
  label: string;
  durationSeconds: number;
  endAt: string;
  status: TimerStatus;
}

// plugins/temporal/src/scheduleRoutineTool.ts's return shape
export type ScheduledJobStatus = 'active' | 'completed' | 'cancelled' | 'capped' | 'paused';
export type ScheduleKind = 'once' | 'daily' | 'cron' | 'interval';
/** Why the last firing did or did not run. Null until the first attempt (db/migrations/0152). */
export type JobOutcome = 'fired' | 'late' | 'skipped' | 'failed' | 'expired';

export interface ScheduledAlarm {
  jobId: string;
  title: string;
  scheduleKind: ScheduleKind;
  timeOfDay: string | null;
  cronExpression: string | null;
  intervalSeconds: number | null;
  timezone: string;
  status: ScheduledJobStatus;
  nextRunAt: string;
  lastRunAt: string | null;
  lastOutcome: JobOutcome | null;
  lastOutput: string | null;
  retryAt: string | null;
  expiresAt: string | null;
  runCount: number;
}

// plugins/temporal/src/listTemporalStateTool.ts's grouped return shape
export interface TemporalState {
  running: ActiveTimer[];
  completed: ActiveTimer[];
  cancelled: ActiveTimer[];
  upcomingAlarms: ScheduledAlarm[];
  recentlyFiredAlarms: ScheduledAlarm[];
}

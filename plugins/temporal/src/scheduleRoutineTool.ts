/**
 * @file plugins/temporal/src/scheduleRoutineTool.ts
 * @stamp 2026-11-25
 * @architectural-role IO Wrapper — the schedule_routine RegisteredTool
 * @description
 * Two shapes in one tool, distinguished by whether jobId is present: creating a new job (title +
 * scheduleKind + the field that kind needs), or updating an existing one's status
 * (active <-> cancelled) — the only update this tool needs.
 *
 * **Four schedule kinds**, because "daily at 08:30" was the only recurring shape and deployments ask
 * for "Mondays", "every six hours" and "first of the month" more often than they ask for a bare
 * time. The vocabulary is standard five-field cron plus an explicit interval, not a set of bespoke
 * kinds: a closed set of named kinds (`weekly`, `monthly`, `hourly`) grows one migration per kind
 * and still cannot express "second Tuesday", while cron can and is already familiar.
 *
 * Which field a kind needs is enforced three times over, on purpose: here (a clear message naming
 * the missing field before any SQL runs), by the DB's own `scheduled_jobs_kind_fields` CHECK
 * (0152), and by the arithmetic in orchestrator/src/util/scheduleNext.ts which throws on a schedule
 * it cannot evaluate. A caller gets a sentence rather than a raw constraint violation; a stale row
 * that somehow reaches the dispatcher still fails loudly instead of silently never firing.
 *
 * `classification` defaults to 'alarm'. 'agent_routine' requires both `instructions` and
 * `linkedChatId` (the dispatcher runs the routine inside that chat, inheriting its tool allow-list
 * and leaving a real transcript) — enforced here even though the DB CHECK would catch it anyway.
 * maxRunsPerDay/maxTokensPerDay default to the same conservative per-job values the column
 * defaults use (5 / 50,000) when omitted.
 *
 * timezone defaults to workspace_timezone (deps.settings), same pattern as plugins/calendar's
 * get_calendar_schedule and math-utils' date_math. It matters more now than it did for 'daily': a
 * cron expression is meaningless without a zone, and "every 6 hours" is phase-anchored to the
 * instant the job was created, which is unambiguous.
 *
 * `expiresAt` is optional on create. A one-off reminder can carry one; a routine that runs until
 * someone cancels it simply omits it. This is what stops a forgotten routine from asking forever
 * without anyone having to remember it exists.
 *
 * @api-declaration
 * createScheduleRoutineTool(settings) — returns the schedule_routine RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session; reads workspace_timezone live
 *                      via settings on every create call)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given), orchestrator_settings (via settings)]
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { nextScheduledRun, describeSchedule, type ScheduledJobSchedule } from '@dibbler/orchestrator/schedule-next';

type OrchestratorSettingsStore = PluginDeps['settings'];

interface JobRow {
  job_id: string;
  title: string;
  classification: string;
  schedule_kind: string;
  time_of_day: string | null;
  cron_expression?: string | null;
  interval_seconds?: number | null;
  timezone: string;
  status: string;
  next_run_at: string;
  last_run_at?: string | null;
  last_outcome?: string | null;
  last_output?: string | null;
  retry_at?: string | null;
  expires_at?: string | null;
  run_count?: number;
  instructions?: string | null;
  max_runs_per_day?: number;
  max_tokens_per_day?: number;
}

function shapeJob(row: JobRow) {
  return {
    jobId: row.job_id,
    title: row.title,
    classification: row.classification,
    scheduleKind: row.schedule_kind,
    timeOfDay: row.time_of_day,
    cronExpression: row.cron_expression ?? null,
    intervalSeconds: row.interval_seconds ?? null,
    timezone: row.timezone,
    status: row.status,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at ?? null,
    lastOutcome: row.last_outcome ?? null,
    lastOutput: row.last_output ?? null,
    retryAt: row.retry_at ?? null,
    expiresAt: row.expires_at ?? null,
    runCount: row.run_count ?? 0,
    instructions: row.instructions ?? undefined,
    maxRunsPerDay: row.max_runs_per_day,
    maxTokensPerDay: row.max_tokens_per_day,
  };
}

const DEFAULT_MAX_RUNS_PER_DAY = 5;
const DEFAULT_MAX_TOKENS_PER_DAY = 50_000;
const MIN_INTERVAL_SECONDS = 60;

type ScheduleKind = 'once' | 'daily' | 'cron' | 'interval';

interface CreateArgs {
  title: string;
  scheduleKind: ScheduleKind;
  runAt?: string;
  timeOfDay?: string;
  cronExpression?: string;
  intervalSeconds?: number;
  timezone?: string;
  classification?: 'alarm' | 'agent_routine';
  linkedChatId?: string;
  instructions?: string;
  maxRunsPerDay?: number;
  maxTokensPerDay?: number;
  expiresAt?: string;
}

interface UpdateArgs {
  jobId: string;
  status: 'active' | 'cancelled';
}

type ScheduleRoutineArgs = CreateArgs | UpdateArgs;

function isUpdateArgs(value: Record<string, unknown>): boolean {
  return typeof value.jobId === 'string' && value.jobId !== '';
}

function isCreateArgs(value: Record<string, unknown>): boolean {
  if (typeof value.title !== 'string' || value.title.trim() === '') return false;
  const kind = value.scheduleKind;
  if (kind !== 'once' && kind !== 'daily' && kind !== 'cron' && kind !== 'interval') return false;
  if (kind === 'once' && typeof value.runAt !== 'string') return false;
  if (kind === 'daily' && typeof value.timeOfDay !== 'string') return false;
  if (kind === 'cron' && typeof value.cronExpression !== 'string') return false;
  if (kind === 'interval' && (typeof value.intervalSeconds !== 'number' || value.intervalSeconds < MIN_INTERVAL_SECONDS)) return false;
  if (value.timezone !== undefined && typeof value.timezone !== 'string') return false;
  if (value.classification !== undefined && value.classification !== 'alarm' && value.classification !== 'agent_routine') return false;
  if (value.linkedChatId !== undefined && typeof value.linkedChatId !== 'string') return false;
  if (value.instructions !== undefined && typeof value.instructions !== 'string') return false;
  if (value.maxRunsPerDay !== undefined && (typeof value.maxRunsPerDay !== 'number' || value.maxRunsPerDay <= 0)) return false;
  if (value.maxTokensPerDay !== undefined && (typeof value.maxTokensPerDay !== 'number' || value.maxTokensPerDay <= 0)) return false;
  if (value.expiresAt !== undefined && typeof value.expiresAt !== 'string') return false;
  if (value.classification === 'agent_routine') {
    if (typeof value.instructions !== 'string' || value.instructions.trim() === '') return false;
    if (typeof value.linkedChatId !== 'string' || value.linkedChatId === '') return false;
  }
  return true;
}

function isScheduleRoutineArgs(value: unknown): value is ScheduleRoutineArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.jobId === 'string' && v.jobId !== '') {
    return isUpdateArgs(v) && (v.status === 'active' || v.status === 'cancelled');
  }
  return isCreateArgs(v);
}

const RETURNING = `returning job_id, title, classification, schedule_kind, time_of_day, cron_expression,
   interval_seconds, timezone, status, next_run_at, last_run_at, last_outcome, last_output, retry_at,
   expires_at, run_count, instructions, max_runs_per_day, max_tokens_per_day`;

export function createScheduleRoutineTool(settings: OrchestratorSettingsStore): RegisteredTool {
  return {
    definition: {
      name: 'schedule_routine',
      description:
        'Create a recurring or one-time alarm or agent routine, or cancel/reactivate one by jobId. ' +
        'An "alarm" just reminds the deployment. An "agent_routine" wakes the LLM itself, unattended, to ' +
        'carry out its own instructions — requires linkedChatId and instructions, and is subject to a ' +
        'household kill switch and daily run/token caps (Settings tab). ' +
        'scheduleKind picks the shape: "once" (runAt), "daily" (timeOfDay, e.g. "08:30"), "cron" ' +
        '(cronExpression, five fields, e.g. "0 9 * * 1" for Mondays at 09:00) or "interval" ' +
        '(intervalSeconds, e.g. 21600 for every six hours). Use cron for any calendar-shaped recurrence, ' +
        'including weekly and monthly; use interval only for a fixed cadence.',
      parameters: {
        type: 'object',
        properties: {
          jobId: { type: 'string', description: 'Provide to update (status only) an existing job instead of creating a new one.' },
          status: { type: 'string', enum: ['active', 'cancelled'], description: 'Required when jobId is given.' },
          title: { type: 'string', description: 'A short human label, e.g. "Take medication" or "Morning news digest".' },
          scheduleKind: {
            type: 'string',
            enum: ['once', 'daily', 'cron', 'interval'],
            description: '"once" fires a single time; "daily" recurs at a wall-clock time; "cron" follows a five-field expression; "interval" recurs on a fixed cadence.',
          },
          runAt: { type: 'string', description: 'ISO timestamp. Required when scheduleKind is "once".' },
          timeOfDay: { type: 'string', description: '24h "HH:MM". Required when scheduleKind is "daily".' },
          cronExpression: {
            type: 'string',
            description:
              'Required when scheduleKind is "cron": "minute hour day-of-month month day-of-week" in the job\'s timezone. ' +
              'Examples: "0 9 * * 1" (Mondays 09:00), "0 8 1 * *" (first of the month 08:00), "*/30 9-17 * * 1-5" (every 30 min in business hours).',
          },
          intervalSeconds: {
            type: 'number',
            description: 'Required when scheduleKind is "interval": seconds between runs, minimum 60. Missed slots are skipped, not caught up in a burst.',
          },
          timezone: { type: 'string', description: 'IANA zone, e.g. "America/New_York". Defaults to the deployment timezone.' },
          classification: { type: 'string', enum: ['alarm', 'agent_routine'], description: 'Defaults to "alarm".' },
          linkedChatId: {
            type: 'string',
            description: 'The chat session this job relates to. Required for classification "agent_routine" — that chat is where the routine actually runs.',
          },
          instructions: {
            type: 'string',
            description: 'Required for classification "agent_routine": what the LLM should actually do when this routine wakes up unattended.',
          },
          maxRunsPerDay: { type: 'number', description: 'agent_routine only. Defaults to 5.' },
          maxTokensPerDay: { type: 'number', description: 'agent_routine only. Defaults to 50000.' },
          expiresAt: {
            type: 'string',
            description: 'Optional ISO timestamp after which this job stops running, whether or not it succeeded before then.',
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isScheduleRoutineArgs(args)) {
        throw new Error(
          'schedule_routine requires either {jobId, status} to update, or {title, scheduleKind} plus the field that kind needs: ' +
          'runAt (once), timeOfDay (daily), cronExpression (cron) or intervalSeconds (interval).',
        );
      }

      if ('jobId' in args) {
        const [row] = await ctx.db.query<JobRow>(
          `update scheduled_jobs set status = $2, updated_at = now()
           where job_id = $1
           ${RETURNING}`,
          [args.jobId, args.status],
        );
        return row ? { found: true, ...shapeJob(row) } : { found: false, jobId: args.jobId };
      }

      const timezone = args.timezone ?? (await settings.get('workspace_timezone')) ?? 'UTC';

      // Resolve the schedule into a next_run_at through the same arithmetic the dispatcher uses,
      // so a job can never be created with a schedule that will not fire. A bad expression throws
      // here, with the parser's own message naming the field.
      let nextRunAt: Date;
      let schedule: ScheduledJobSchedule;
      switch (args.scheduleKind) {
        case 'once': {
          const runAt = new Date(args.runAt as string);
          if (Number.isNaN(runAt.getTime())) throw new Error(`runAt must be a valid ISO timestamp, got "${args.runAt}"`);
          nextRunAt = runAt;
          schedule = { kind: 'once', nextRunAt: runAt };
          break;
        }
        case 'daily': {
          schedule = { kind: 'daily', timeOfDay: args.timeOfDay as string, timezone };
          nextRunAt = nextScheduledRun(schedule, new Date())!;
          break;
        }
        case 'cron': {
          schedule = { kind: 'cron', cronExpression: args.cronExpression as string, timezone };
          nextRunAt = nextScheduledRun(schedule, new Date())!;
          break;
        }
        case 'interval': {
          const intervalSeconds = args.intervalSeconds as number;
          // Phase-anchored on creation: "every 6 hours" from now, which is the only unambiguous
          // reading when there is no wall-clock time to anchor to.
          nextRunAt = new Date(Date.now() + intervalSeconds * 1000);
          schedule = { kind: 'interval', intervalSeconds, anchorAt: nextRunAt, timezone };
          break;
        }
      }

      if (args.expiresAt !== undefined) {
        const expiresAt = new Date(args.expiresAt);
        if (Number.isNaN(expiresAt.getTime())) throw new Error(`expiresAt must be a valid ISO timestamp, got "${args.expiresAt}"`);
        if (expiresAt.getTime() <= nextRunAt.getTime()) {
          throw new Error(`expiresAt (${expiresAt.toISOString()}) must be after the first run (${nextRunAt.toISOString()})`);
        }
      }

      const classification = args.classification ?? 'alarm';
      const [row] = await ctx.db.query<JobRow>(
        `insert into scheduled_jobs
           (user_id, title, classification, schedule_kind, time_of_day, cron_expression, interval_seconds, timezone,
            next_run_at, linked_chat_id, instructions, max_runs_per_day, max_tokens_per_day, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         ${RETURNING}`,
        [
          ctx.userId,
          args.title,
          classification,
          args.scheduleKind,
          args.scheduleKind === 'daily' ? args.timeOfDay : null,
          args.scheduleKind === 'cron' ? args.cronExpression : null,
          args.scheduleKind === 'interval' ? args.intervalSeconds : null,
          timezone,
          nextRunAt.toISOString(),
          args.linkedChatId ?? null,
          classification === 'agent_routine' ? args.instructions : null,
          args.maxRunsPerDay ?? DEFAULT_MAX_RUNS_PER_DAY,
          args.maxTokensPerDay ?? DEFAULT_MAX_TOKENS_PER_DAY,
          args.expiresAt ? new Date(args.expiresAt).toISOString() : null,
        ],
      );
      // `scheduleText` is the same sentence the dispatcher's log line uses, so a caller reading a
      // tool result and an install reading a log agree about what was scheduled.
      return { ...shapeJob(row!), scheduleText: describeSchedule(schedule) };
    },
  };
}

/**
 * @file orchestrator/src/orchestrator/scheduledJobClaim.ts
 * @stamp 2026-11-25
 * @architectural-role IO Wrapper — claims due scheduled_jobs rows and records how a firing went
 * @description
 * Two dispatchers read the same table for two different classifications: plugins/temporal/src/
 * jobPoll.ts fires 'alarm' rows (deliver a notification), orchestrator/orchestrator/
 * agentRoutineDispatch.ts runs 'agent_routine' rows (wake the reasoning loop). Until now each had
 * its own copy of the claim SQL and its own idea of when a row advanced, which was survivable while
 * there were two schedule kinds and neither recorded an outcome. Four kinds and five outcomes make
 * that a drift waiting to happen: an alarm and a routine created with the same cron expression must
 * fire at the same instants, and "why did this stop" must have one answer shape.
 *
 * **The claim advances state before the work runs, deliberately.** A crash mid-run leaves the row
 * already advanced, so the job silently skips one firing instead of double-billing the same LLM
 * usage twice. That ordering is the whole reason this is a separate step from the run.
 *
 * **A retry is a second chance at the same slot, not a new slot.** `next_run_at` has already moved
 * on when a run fails, so a failure sets `retry_at` and leaves `next_run_at` alone; the row is due
 * again when `retry_at` arrives, and claiming a retry clears `retry_at` without advancing
 * `next_run_at` a second time. That is what stops a blip at 07:00 from either costing the whole day
 * or from pushing the schedule an extra day forward.
 *
 * **A retry is only ever armed by a caught failure, never by a crash.** recordJobFailure is what
 * writes `retry_at`, and a crash never reaches it. So the crash case (skip one firing, no charge)
 * and the failure case (one bounded retry, then back off) stay distinguishable, and neither can turn
 * into a burst.
 *
 * A 'once' job is the one kind that cannot retry: its claim is what flips it to 'completed', and
 * un-completing it to retry would reintroduce exactly the double-fire the advance-first rule exists
 * to prevent. It records its outcome and stays completed; the deployment reschedules if it matters.
 * Worth stating plainly because it is a deliberate asymmetry, not an oversight.
 *
 * @api-declaration
 * ScheduledJobScheduleFields, DueScheduledJob — what a claim returns
 * selectDueJobs(session, classification, now) — due rows, locked, advancing their own state
 * scheduleOf(job) — the row's schedule as scheduleNext.ts's union
 * recordJobOutcome(session, job, output, now) — writes last_outcome/last_output/counters
 * recordJobFailure(session, jobId, message, now) — a failed run: counts it, sets the retry or pauses
 * SCHEDULED_JOB_MAX_CONSECUTIVE_FAILURES — how many failures in a row pause a job
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected DbSession)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { DbSession } from '../io/postgres.js';
import { nextScheduledRun, type ScheduledJobSchedule } from '../util/scheduleNext.js';

/** A firing that arrives this long after its slot is recorded as 'late' rather than 'fired'. The
 *  dispatcher polls every 5s, so anything beyond a minute means the process was not running. */
const LATE_AFTER_MS = 60_000;

/** Consecutive failures before the scheduler pauses a job on its own. */
const MAX_CONSECUTIVE_FAILURES = 5;

/** Retry backoff: one minute doubling to a quarter hour. A provider blip clears on the first retry;
 *  a broken job backs off instead of re-billing every tick. */
const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 15 * 60_000;

export interface ScheduledJobScheduleFields {
  job_id: string;
  title: string;
  schedule_kind: string;
  time_of_day: string | null;
  cron_expression: string | null;
  interval_seconds: number | null;
  timezone: string;
  next_run_at: string;
  retry_at: string | null;
  expires_at: string | null;
}

export interface DueScheduledJob extends ScheduledJobScheduleFields {
  /** Present only for 'agent_routine' rows. */
  instructions?: string | null;
  linked_chat_id?: string | null;
}

export type JobOutcome = 'fired' | 'late' | 'skipped' | 'failed' | 'expired';

const CLAIM_COLUMNS = `job_id, title, schedule_kind, time_of_day, cron_expression, interval_seconds,
   timezone, next_run_at, retry_at, expires_at`;

export function scheduleOf(job: ScheduledJobScheduleFields): ScheduledJobSchedule {
  switch (job.schedule_kind) {
    case 'daily':
      return { kind: 'daily', timeOfDay: job.time_of_day ?? '00:00', timezone: job.timezone };
    case 'cron':
      return { kind: 'cron', cronExpression: job.cron_expression ?? '0 0 * * *', timezone: job.timezone };
    case 'interval':
      return {
        kind: 'interval',
        intervalSeconds: job.interval_seconds ?? 3600,
        anchorAt: new Date(job.next_run_at),
        timezone: job.timezone,
      };
    default:
      return { kind: 'once', nextRunAt: new Date(job.next_run_at) };
  }
}

/** Whether a firing is late enough to be worth recording as such. */
function isLate(job: DueScheduledJob, now: Date): boolean {
  return now.getTime() - new Date(job.next_run_at).getTime() >= LATE_AFTER_MS;
}

function hasExpired(job: DueScheduledJob, now: Date): boolean {
  return job.expires_at !== null && new Date(job.expires_at).getTime() <= now.getTime();
}

/** A row is due for a retry when its next real slot is still in the future but the retry it armed
 *  has come up. */
function isRetry(job: DueScheduledJob, now: Date): boolean {
  return job.retry_at !== null
    && new Date(job.retry_at).getTime() <= now.getTime()
    && new Date(job.next_run_at).getTime() > now.getTime();
}

/**
 * Selects this classification's due rows inside the caller's already-scoped transaction, locks them
 * (`for update`, so an overlapping tick finds nothing left once this commits), and advances each
 * one's state before returning them. The caller runs the actual work afterwards, outside the lock.
 *
 * `retry_at` participates in due-ness, so a failed job's second attempt really happens instead of
 * being hidden behind a `next_run_at` that already points at tomorrow.
 */
export async function selectDueJobs(
  session: DbSession,
  classification: 'alarm' | 'agent_routine',
  now: Date,
): Promise<DueScheduledJob[]> {
  const extraColumns = classification === 'agent_routine' ? ', instructions, linked_chat_id' : '';
  const roster = `select ${CLAIM_COLUMNS}${extraColumns}
       from scheduled_jobs
       where status = 'active' and classification = $1
         and (next_run_at <= $2 or (retry_at is not null and retry_at <= $2))
       for update`;

  const due = await session.query<DueScheduledJob>(roster, [classification, now.toISOString()]);

  const runnable: DueScheduledJob[] = [];
  for (const job of due) {
    if (hasExpired(job, now)) {
      await session.query(
        `update scheduled_jobs
            set status = 'completed', last_outcome = 'expired', last_output = $2, retry_at = null, updated_at = now()
          where job_id = $1`,
        [job.job_id, 'expired before this firing'],
      );
      continue;
    }

    if (job.schedule_kind === 'once') {
      // The firing is the job's whole purpose, so it completes at claim time (see the preamble).
      await session.query(
        `update scheduled_jobs
            set status = 'completed', last_run_at = $2, updated_at = now()
          where job_id = $1`,
        [job.job_id, new Date(job.next_run_at).toISOString()],
      );
      runnable.push(job);
      continue;
    }

    if (isRetry(job, now)) {
      // The slot this retries was already consumed when the first attempt advanced next_run_at.
      // Clearing retry_at is the whole claim; advancing again would skip a day.
      await session.query(
        `update scheduled_jobs set retry_at = null, updated_at = now() where job_id = $1`,
        [job.job_id],
      );
      runnable.push(job);
      continue;
    }

    const next = nextScheduledRun(scheduleOf(job), now);
    await session.query(
      `update scheduled_jobs
          set last_run_at = $2, next_run_at = $3, retry_at = null, updated_at = now()
        where job_id = $1`,
      [job.job_id, new Date(job.next_run_at).toISOString(), next!.toISOString()],
    );
    runnable.push(job);
  }

  return runnable;
}

/** A run that happened. `late` is derived, not passed, so a caller cannot mislabel its own timing. */
export async function recordJobOutcome(
  session: DbSession,
  job: DueScheduledJob,
  output: string | null,
  now: Date,
): Promise<void> {
  const outcome: JobOutcome = isLate(job, now) ? 'late' : 'fired';
  await session.query(
    `update scheduled_jobs
        set last_outcome = $2, last_output = $3, run_count = run_count + 1, failed_count = 0, updated_at = now()
      where job_id = $1`,
    [job.job_id, outcome, output],
  );
}

/**
 * A run that failed. Counts the failure, then either arms one bounded retry on a backoff or — after
 * enough consecutive failures — pauses the job, which is the only honest alternative to failing
 * forever or looking cancelled when nobody cancelled it.
 */
export async function recordJobFailure(
  session: DbSession,
  jobId: string,
  message: string,
  now: Date,
): Promise<void> {
  const rows = await session.query<{ failed_count: number; status: string }>(
    `update scheduled_jobs
        set failed_count = failed_count + 1, last_outcome = 'failed', last_output = $2,
            run_count = run_count + 1, updated_at = now()
      where job_id = $1
      returning failed_count, status`,
    [jobId, message.slice(0, 2000)],
  );
  const failures = rows[0]?.failed_count ?? 1;

  // A 'once' job completed at claim time, so there is no schedule left to retry into: it records the
  // failure and stays completed (see this module's preamble on that asymmetry). Arming retry_at on a
  // completed row would be a note nothing ever reads.
  if (rows[0]?.status !== 'active') return;

  if (failures >= MAX_CONSECUTIVE_FAILURES) {
    await session.query(
      `update scheduled_jobs set status = 'paused', retry_at = null, updated_at = now() where job_id = $1`,
      [jobId],
    );
    return;
  }

  const backoff = Math.min(RETRY_BASE_MS * 2 ** (failures - 1), RETRY_MAX_MS);
  await session.query(
    `update scheduled_jobs set retry_at = $2, updated_at = now() where job_id = $1`,
    [jobId, new Date(now.getTime() + backoff).toISOString()],
  );
}

export const SCHEDULED_JOB_MAX_CONSECUTIVE_FAILURES = MAX_CONSECUTIVE_FAILURES;

/**
 * @file plugins/temporal/src/jobPoll.ts
 * @stamp 2026-11-25
 * @architectural-role IO Wrapper — scheduled_jobs background poll loop (alarm classification only)
 * @description
 * Same per-user-scoped roster-then-loop shape as timerPoll.ts (scheduled_jobs is RLS-forced the
 * same way, db/migrations/0032_scheduled_jobs.sql): withSystemScope reads the deployment roster
 * (`users` has no RLS), then each member's due alarms are claimed inside that member's own
 * withUserScope transaction.
 *
 * The claim itself is no longer implemented here. Four schedule kinds, five run outcomes, a retry
 * backoff and pause-after-N-failures are shared with agentRoutineDispatch.ts, and two copies of
 * that SQL is precisely how an alarm and a routine created with the same cron expression would
 * start firing at different times. orchestrator/orchestrator/scheduledJobClaim.ts owns it; this
 * file owns only what is specific to an alarm: delivering the reminder and deciding what a
 * delivery failure means.
 *
 * An 'alarm' is supposed to actually remind the deployment, so a claimed row is delivered through
 * @dibbler/orchestrator/notification-sender's sendWorkspaceNotification — the same shared
 * gate-check-then-send-then-log path plugins/notifications' send_push_notification tool uses.
 * provider is undefined when ntfy_topic isn't configured (same as notifications/index.ts's own
 * registerTools gate), so the state transition still happens with nothing to deliver through.
 *
 * **A delivery failure is recorded, not retried.** The job fired — that is true whether or not the
 * push landed — so recordJobOutcome still runs, and the failure is written into last_output for the
 * household to see. Arming a retry here would ring the same alarm twice, which for "take your
 * medication" is worse than one missed push. A failed *run* (which for an alarm cannot really
 * happen) still goes through recordJobFailure for consistency with routines.
 *
 * Only classification = 'alarm' is dispatched here; agentRoutineDispatch.ts owns 'agent_routine'.
 *
 * @api-declaration
 * startJobPollLoop(db, resolveProvider, settings) — begins polling every POLL_INTERVAL_MS and
 *   returns a stop function. The provider is resolved per tick, so rotating ntfy_topic applies on
 *   the next pass instead of waiting for a process restart.
 * pollJobsTick(db, provider, settings) — one poll cycle, exported so verify scripts can drive it
 *   directly
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO; owns the interval timer; delegates to the given NotificationProvider)
 *     state_ownership: [the setInterval timer this starts]
 *     external_io:     [Postgres, via the PostgresClient it's given; whatever NotificationProvider it's given does]
 */

import { log } from '@dibbler/orchestrator/logger';
import type { PostgresClient } from '@dibbler/orchestrator/postgres';
import type { NotificationProvider } from '@dibbler/orchestrator/ntfy-provider';
import { sendWorkspaceNotification } from '@dibbler/orchestrator/notification-sender';
import {
  recordJobFailure,
  recordJobOutcome,
  selectDueJobs,
  type DueScheduledJob,
} from '@dibbler/orchestrator/scheduled-job-claim';
import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';

type OrchestratorSettingsStore = PluginDeps['settings'];

const POLL_INTERVAL_MS = 5_000;

interface UserRow {
  user_id: string;
}

async function fireDueAlarmsForUser(
  db: PostgresClient,
  userId: string,
  provider: NotificationProvider | undefined,
  settings: OrchestratorSettingsStore,
): Promise<void> {
  const now = new Date();
  await db.withUserScope(userId, async (session) => {
    const due = await selectDueJobs(session, 'alarm', now);

    for (const job of due) {
      let deliveryError: string | null = null;
      if (provider) {
        try {
          await sendWorkspaceNotification(session, userId, provider, settings, {
            title: job.title,
            message: 'Your scheduled alarm is due.',
            tags: ['alarm_clock'],
          });
        } catch (err) {
          deliveryError = err instanceof Error ? err.message : String(err);
          log.error('alarm fired but its notification failed to send', { userId, jobId: job.job_id, err });
        }
      }

      try {
        // The job did fire. Saying so is honest even when the push did not land, and the reason is
        // kept next to it rather than replacing it.
        await recordJobOutcome(session, job, deliveryError ? `delivered: no — ${deliveryError}` : null, now);
        log.info('scheduled alarm fired', { userId, jobId: job.job_id, kind: job.schedule_kind, delivered: !deliveryError });
      } catch (err) {
        await recordJobFailure(session, job.job_id, err instanceof Error ? err.message : String(err), now);
        log.error('alarm fired but recording its outcome failed', { userId, jobId: job.job_id, err });
      }
    }
  });
}

export async function pollJobsTick(
  db: PostgresClient,
  provider: NotificationProvider | undefined,
  settings: OrchestratorSettingsStore,
): Promise<void> {
  const users = await db.withSystemScope((session) => session.query<UserRow>('select user_id from users'));
  for (const { user_id } of users) {
    await fireDueAlarmsForUser(db, user_id, provider, settings);
  }
}

export function startJobPollLoop(
  db: PostgresClient,
  resolveProvider: () => Promise<NotificationProvider | undefined>,
  settings: OrchestratorSettingsStore,
): () => void {
  const tick = () => {
    resolveProvider()
      .then((provider) => pollJobsTick(db, provider, settings))
      .catch((err) => log.error('scheduled_jobs poll tick failed', err));
  };
  tick();
  const timer = setInterval(tick, POLL_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** Re-exported so a caller that already imports this module has the row shape without reaching
 *  into core's claim module for a type only. */
export type { DueScheduledJob };

/**
 * @file orchestrator/src/io/llm/llmGateCaps.ts
 * @stamp 2026-10-21
 * @architectural-role IO Wrapper — the agent_routine cap accounting behind llmGate.ts's single
 * metering seam
 * @description
 * Split out of llmGate.ts to keep that module under its 300-line budget (principles.md §10)
 * once streaming joined the same gate. This file owns only the "is an unattended routine allowed
 * to start / has it now spent its budget" queries against scheduled_jobs and llm_calls; llmGate.ts
 * owns the ambient call context, the llm_calls rows themselves, and the provider seam. Neither
 * file reaches the model.
 *
 * Both caps are rolling 24-hour windows (`created_at > now() - interval '1 day'`), not a
 * calendar-day reset in workspace_timezone — same simpler shape notification_logs' hourly rate
 * cap already uses, and avoids a timezone-conversion query for what "per day" needs to mean here.
 *
 * Token caps are necessarily a soft, after-the-fact ceiling: a call's own token cost isn't known
 * until it returns, so the pre-flight check can only refuse a call from starting once *prior*
 * calls already put today's tally at or past the cap — a job sitting just under its limit can
 * still make one more call that pushes it over before the next one is refused. Call-count caps
 * are exact by contrast, since the count of calls made so far is always precisely known.
 *
 * @api-declaration
 * preflightAgentRoutineCheck(db, settings, jobId) — throws with the reason if the deployment
 *   switch is off, the job isn't active, or either job/household cap is already met; returns
 *   silently when the call may proceed
 * reactToBreach(db, settings, jobId) — after a successful call is logged, trips the same breaker
 *   a human would: the job to 'capped', or the deployment agent_routines_enabled switch off
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads/writes, settings reads/writes)
 *     state_ownership: []
 *     external_io:     [Postgres (via db.withSystemScope), OrchestratorSettingsStore]
 */

import type { PostgresClient } from '../postgres.js';
import type { OrchestratorSettingsStore } from '../orchestratorSettings.js';

const DEFAULT_HOUSEHOLD_MAX_RUNS_PER_DAY = 20;
const DEFAULT_HOUSEHOLD_MAX_TOKENS_PER_DAY = 200_000;

interface JobCapRow {
  status: string;
  max_runs_per_day: number;
  max_tokens_per_day: number;
}

interface TallyRow {
  calls: number;
  tokens: number;
}

async function loadJobCaps(db: PostgresClient, jobId: string): Promise<JobCapRow | undefined> {
  const rows = await db.withSystemScope((session) =>
    session.query<JobCapRow>(
      `select status, max_runs_per_day, max_tokens_per_day from scheduled_jobs where job_id = $1`,
      [jobId],
    ),
  );
  return rows[0];
}

async function tallySince(db: PostgresClient, where: string, params: unknown[]): Promise<TallyRow> {
  const rows = await db.withSystemScope((session) =>
    session.query<{ calls: string; tokens: string }>(
      `select count(*)::text as calls, coalesce(sum(total_tokens), 0)::text as tokens
       from llm_calls where outcome = 'ok' and created_at > now() - interval '1 day' and ${where}`,
      params,
    ),
  );
  return { calls: Number(rows[0]?.calls ?? '0'), tokens: Number(rows[0]?.tokens ?? '0') };
}

/** Refuses (throws) before ever calling the base provider if the deployment switch is off, the job
 *  itself isn't active, or either cap (job or household, calls or tokens) is already at/over its
 *  ceiling from prior calls. Returns nothing on success — silence means "go ahead." */
export async function preflightAgentRoutineCheck(
  db: PostgresClient,
  settings: OrchestratorSettingsStore,
  jobId: string,
): Promise<void> {
  const enabled = (await settings.get('agent_routines_enabled')) === 'true';
  if (!enabled) throw new Error('agent_routines_enabled is off — this routine will not run until re-enabled in Settings');

  const job = await loadJobCaps(db, jobId);
  if (!job) throw new Error(`scheduled_jobs row ${jobId} not found`);
  if (job.status !== 'active') throw new Error(`job ${jobId} is '${job.status}', not 'active' — refusing to dispatch`);

  const jobTally = await tallySince(db, 'job_id = $1', [jobId]);
  if (jobTally.calls >= job.max_runs_per_day) {
    throw new Error(`job ${jobId} already made ${jobTally.calls} calls today (cap ${job.max_runs_per_day})`);
  }
  if (jobTally.tokens >= job.max_tokens_per_day) {
    throw new Error(`job ${jobId} already used ${jobTally.tokens} tokens today (cap ${job.max_tokens_per_day})`);
  }

  const deploymentMaxRuns = Number((await settings.get('agent_routine_max_runs_per_day')) ?? DEFAULT_HOUSEHOLD_MAX_RUNS_PER_DAY);
  const deploymentMaxTokens = Number((await settings.get('agent_routine_max_tokens_per_day')) ?? DEFAULT_HOUSEHOLD_MAX_TOKENS_PER_DAY);
  const deploymentTally = await tallySince(db, `kind = 'agent_routine'`, []);
  if (deploymentTally.calls >= deploymentMaxRuns) {
    throw new Error(`household already made ${deploymentTally.calls} agent_routine calls today (cap ${deploymentMaxRuns})`);
  }
  if (deploymentTally.tokens >= deploymentMaxTokens) {
    throw new Error(`household already used ${deploymentTally.tokens} agent_routine tokens today (cap ${deploymentMaxTokens})`);
  }
}

/** Runs after a successful call is logged: re-tallies including the call just made, and trips the
 *  same breaker a human would (per-job -> that job's own status; deployment-wide -> the same
 *  agent_routines_enabled switch the big red button controls) if either cap is now met. */
export async function reactToBreach(
  db: PostgresClient,
  settings: OrchestratorSettingsStore,
  jobId: string,
): Promise<void> {
  const job = await loadJobCaps(db, jobId);
  if (!job || job.status !== 'active') return;

  const jobTally = await tallySince(db, 'job_id = $1', [jobId]);
  if (jobTally.calls >= job.max_runs_per_day || jobTally.tokens >= job.max_tokens_per_day) {
    await db.withSystemScope((session) =>
      session.query(
        `update scheduled_jobs set status = 'capped', capped_reason = $2, updated_at = now()
         where job_id = $1 and status = 'active'`,
        [jobId, `daily cap reached: ${jobTally.calls} calls / ${jobTally.tokens} tokens`],
      ),
    );
    return;
  }

  const deploymentMaxRuns = Number((await settings.get('agent_routine_max_runs_per_day')) ?? DEFAULT_HOUSEHOLD_MAX_RUNS_PER_DAY);
  const deploymentMaxTokens = Number((await settings.get('agent_routine_max_tokens_per_day')) ?? DEFAULT_HOUSEHOLD_MAX_TOKENS_PER_DAY);
  const deploymentTally = await tallySince(db, `kind = 'agent_routine'`, []);
  if (deploymentTally.calls >= deploymentMaxRuns || deploymentTally.tokens >= deploymentMaxTokens) {
    await settings.set('agent_routines_enabled', 'false');
    await settings.set(
      'agent_routines_disabled_reason',
      `household daily cap reached: ${deploymentTally.calls} calls / ${deploymentTally.tokens} tokens`,
    );
  }
}

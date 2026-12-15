// Proves all four tools end to end through info/registerTools (the real loader contract), plus
// timerPoll.ts's pollTick and jobPoll.ts's pollJobsTick directly (rather than waiting on real
// wall-clock setInterval ticks) — same small stateful fake Postgres pool style as plugins/lists'
// verify-lists.mjs, since these tools genuinely depend on prior state.
//
// What it covers, in order:
//   - every schedule kind a job can be created with (once / daily / cron / interval), including the
//     rejection messages for a kind missing its own field and a cron expression that never matches
//   - a fired 'alarm' actually delivering through the NotificationProvider it's given, and a fired
//     alarm with no provider advancing state without erroring
//   - the run-outcome columns (0152): a firing records 'fired' or 'late', an expired job records
//     'expired' and never delivers, a delivery failure is recorded next to the outcome rather than
//     replacing it
//   - DST arithmetic through nextDailyOccurrence and nextCronOccurrence, since a scheduler that is
//     an hour out is the classic silent bug

import { createPostgresClient } from '@dibbler/orchestrator/postgres';
import { createToolRegistry } from '@dibbler/orchestrator/tool-registry';
import { info, registerTools } from '../dist/index.js';
import { pollTick } from '../dist/timerPoll.js';
import { pollJobsTick } from '../dist/jobPoll.js';
import { nextDailyOccurrence } from '@dibbler/orchestrator/next-occurrence';
import { nextCronOccurrence } from '@dibbler/orchestrator/cron-schedule';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function createFakePool(users) {
  const timers = [];
  const jobs = [];
  const notificationLogs = [];
  let timerCounter = 0;
  let jobCounter = 0;

  return {
    timers,
    jobs,
    notificationLogs,
    async connect() {
      let scopedUserId;
      return {
        async query(sql, params = []) {
          const q = sql.replace(/\s+/g, ' ').trim();
          if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rows: [] };
          if (q.includes('set_config')) {
            scopedUserId = params[0];
            return { rows: [] };
          }

          if (q.includes('select user_id from users')) {
            return { rows: users.map((u) => ({ user_id: u })) };
          }

          if (q.startsWith('insert into active_timers')) {
            const [userId, label, durationSeconds, endAt, linkedListItemId, linkedNoteId, linkedChatId] = params;
            assert(scopedUserId === userId, 'set_timer inserts scoped to the requesting user');
            const timer_id = `timer-${++timerCounter}`;
            timers.push({
              timer_id,
              user_id: userId,
              label: label ?? 'Timer',
              duration_seconds: durationSeconds,
              end_at: endAt,
              status: 'running',
              linked_list_item_id: linkedListItemId,
              linked_note_id: linkedNoteId,
              linked_chat_id: linkedChatId,
              updated_at: new Date().toISOString(),
            });
            const row = timers[timers.length - 1];
            return { rows: [{ timer_id: row.timer_id, label: row.label, duration_seconds: row.duration_seconds, end_at: row.end_at, status: row.status }] };
          }

          if (q.includes("update active_timers set status = 'cancelled'")) {
            const [timerId] = params;
            const timer = timers.find((t) => t.timer_id === timerId && t.user_id === scopedUserId && t.status === 'running');
            if (!timer) return { rows: [] };
            timer.status = 'cancelled';
            timer.updated_at = new Date().toISOString();
            return { rows: [{ timer_id: timer.timer_id }] };
          }

          if (q.includes("update active_timers set status = 'completed'")) {
            const now = Date.now();
            const due = timers.filter((t) => t.user_id === scopedUserId && t.status === 'running' && new Date(t.end_at).getTime() <= now);
            for (const t of due) {
              t.status = 'completed';
              t.updated_at = new Date().toISOString();
            }
            return { rows: due.map((t) => ({ timer_id: t.timer_id })) };
          }

          if (q.includes('select timer_id, label, duration_seconds, end_at, status from active_timers')) {
            const oneHourAgo = Date.now() - 60 * 60 * 1000;
            const rows = timers.filter(
              (t) => t.user_id === scopedUserId && (t.status === 'running' || new Date(t.updated_at).getTime() > oneHourAgo),
            );
            return { rows: rows.map((t) => ({ timer_id: t.timer_id, label: t.label, duration_seconds: t.duration_seconds, end_at: t.end_at, status: t.status })) };
          }

          if (q.startsWith('insert into scheduled_jobs')) {
            const [
              userId, title, classification, scheduleKind, timeOfDay, cronExpression, intervalSeconds,
              timezone, nextRunAt, linkedChatId, instructions, maxRunsPerDay, maxTokensPerDay, expiresAt,
            ] = params;
            assert(scopedUserId === userId, 'schedule_routine inserts scoped to the requesting user');
            const job_id = `job-${++jobCounter}`;
            jobs.push({
              job_id,
              user_id: userId,
              title,
              classification,
              schedule_kind: scheduleKind,
              time_of_day: timeOfDay,
              cron_expression: cronExpression,
              interval_seconds: intervalSeconds,
              timezone,
              status: 'active',
              last_run_at: null,
              next_run_at: nextRunAt,
              retry_at: null,
              expires_at: expiresAt,
              last_outcome: null,
              last_output: null,
              run_count: 0,
              failed_count: 0,
              linked_chat_id: linkedChatId,
              instructions,
              max_runs_per_day: maxRunsPerDay,
              max_tokens_per_day: maxTokensPerDay,
              updated_at: new Date().toISOString(),
            });
            return { rows: [jobs[jobs.length - 1]] };
          }

          if (q.startsWith('update scheduled_jobs set status = $2')) {
            const [jobId, status] = params;
            const job = jobs.find((j) => j.job_id === jobId && j.user_id === scopedUserId);
            if (!job) return { rows: [] };
            job.status = status;
            job.updated_at = new Date().toISOString();
            return { rows: [job] };
          }

          // --- the shared claim (scheduledJobClaim.ts). Matched on `for update` so it cannot
          // swallow list_temporal_state's read, which starts with the same column list. ---
          if (q.includes('for update') && q.startsWith('select job_id, title, schedule_kind')) {
            const [classification, nowIso] = params;
            const now = new Date(nowIso).getTime();
            const due = jobs.filter(
              (j) =>
                j.user_id === scopedUserId &&
                j.status === 'active' &&
                j.classification === classification &&
                (new Date(j.next_run_at).getTime() <= now || (j.retry_at != null && new Date(j.retry_at).getTime() <= now)),
            );
            return {
              rows: due.map((j) => ({
                job_id: j.job_id,
                title: j.title,
                schedule_kind: j.schedule_kind,
                time_of_day: j.time_of_day,
                cron_expression: j.cron_expression,
                interval_seconds: j.interval_seconds,
                timezone: j.timezone,
                next_run_at: j.next_run_at,
                retry_at: j.retry_at,
                expires_at: j.expires_at,
              })),
            };
          }

          if (q.includes("set status = 'completed', last_outcome = 'expired'")) {
            const [jobId, output] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.status = 'completed';
            job.last_outcome = 'expired';
            job.last_output = output;
            job.retry_at = null;
            return { rows: [] };
          }

          if (q.includes("set status = 'completed', last_run_at = $2")) {
            const [jobId, lastRunAt] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.status = 'completed';
            job.last_run_at = lastRunAt;
            return { rows: [] };
          }

          if (q.includes('set retry_at = null, updated_at = now()')) {
            const [jobId] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.retry_at = null;
            return { rows: [] };
          }

          if (q.includes('set last_run_at = $2, next_run_at = $3, retry_at = null')) {
            const [jobId, lastRunAt, nextRunAt] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.last_run_at = lastRunAt;
            job.next_run_at = nextRunAt;
            job.retry_at = null;
            return { rows: [] };
          }

          if (q.includes('failed_count = failed_count + 1')) {
            const [jobId, message] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.failed_count += 1;
            job.run_count += 1;
            job.last_outcome = 'failed';
            job.last_output = message;
            return { rows: [{ failed_count: job.failed_count }] };
          }

          if (q.includes("set status = 'paused'")) {
            const [jobId] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.status = 'paused';
            job.retry_at = null;
            return { rows: [] };
          }

          if (q.includes('set retry_at = $2')) {
            const [jobId, retryAt] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.retry_at = retryAt;
            return { rows: [] };
          }

          if (q.includes('set last_outcome = $2, last_output = $3, run_count = run_count + 1, failed_count = 0')) {
            const [jobId, outcome, output] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.last_outcome = outcome;
            job.last_output = output;
            job.run_count += 1;
            job.failed_count = 0;
            return { rows: [] };
          }

          if (q.startsWith('select job_id, title, schedule_kind, time_of_day, cron_expression, interval_seconds, timezone, status')) {
            const oneHourAgo = Date.now() - 60 * 60 * 1000;
            const rows = jobs.filter(
              (j) =>
                j.user_id === scopedUserId &&
                j.classification === 'alarm' &&
                (j.status === 'active' || j.status === 'paused' || new Date(j.updated_at).getTime() > oneHourAgo),
            );
            return {
              rows: rows.map((j) => ({
                job_id: j.job_id,
                title: j.title,
                schedule_kind: j.schedule_kind,
                time_of_day: j.time_of_day,
                cron_expression: j.cron_expression,
                interval_seconds: j.interval_seconds,
                timezone: j.timezone,
                status: j.status,
                next_run_at: j.next_run_at,
                last_run_at: j.last_run_at,
                last_outcome: j.last_outcome,
                last_output: j.last_output,
                retry_at: j.retry_at,
                expires_at: j.expires_at,
                run_count: j.run_count,
              })),
            };
          }

          if (q.includes('insert into notification_logs')) {
            const [userId, title, body, priority, status, error] = params;
            assert(scopedUserId === userId, 'alarm notification_logs insert is scoped to the requesting user');
            notificationLogs.push({ user_id: userId, title, body, priority, status, error });
            return { rows: [] };
          }

          if (q.includes('select count(*)::text as count from notification_logs')) {
            const [userId] = params;
            const count = notificationLogs.filter((l) => l.user_id === userId && l.status === 'sent').length;
            return { rows: [{ count: String(count) }] };
          }

          throw new Error(`fake pool: unhandled query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

assert(info.id === 'temporal' && /^[a-z0-9_-]+$/.test(info.id), 'info.id is present and matches the id format pluginLoader.ts requires');

const fakePool = createFakePool(['user-a', 'user-b']);
const db = createPostgresClient(fakePool);

const fakeSettings = { get: async () => 'America/Los_Angeles' };
const tools = await registerTools({ db, settings: fakeSettings });
assert(tools.length === 4, 'registerTools returns exactly four tools');
const registry = createToolRegistry(tools);
for (const name of ['set_timer', 'cancel_timer', 'list_temporal_state', 'schedule_routine']) {
  assert(registry.definitions().some((d) => d.name === name), `${name} is registered`);
}

// --- set_timer ---
let runningTimerId;
let shortTimerId;
await db.withUserScope('user-a', async (session) => {
  const result = await registry.get('set_timer').handler({ durationSeconds: 3600 }, { userId: 'user-a', db: session });
  assert(result.label === 'Timer', 'set_timer defaults label to "Timer" when omitted');
  assert(result.status === 'running', 'a newly-set timer is running');
  runningTimerId = result.timerId;

  const labeled = await registry.get('set_timer').handler({ durationSeconds: 1, label: 'Break' }, { userId: 'user-a', db: session });
  assert(labeled.label === 'Break', 'set_timer honors an explicit label');
  shortTimerId = labeled.timerId;
});

// --- cancel_timer ---
await db.withUserScope('user-a', async (session) => {
  const cancelled = await registry.get('cancel_timer').handler({ timerId: runningTimerId }, { userId: 'user-a', db: session });
  assert(cancelled.found === true && cancelled.status === 'cancelled', 'cancel_timer cancels a running timer');

  const again = await registry.get('cancel_timer').handler({ timerId: runningTimerId }, { userId: 'user-a', db: session });
  assert(again.found === false, 'cancelling an already-cancelled timer is a no-op, not an error');
});

// --- pollTick completes due timers, scoped per user ---
{
  await new Promise((resolve) => setTimeout(resolve, 1100)); // let shortTimerId's 1s duration elapse
  await pollTick(db);

  let sawCompleted = false;
  await db.withUserScope('user-a', async (session) => {
    const state = await registry.get('list_temporal_state').handler({}, { userId: 'user-a', db: session });
    sawCompleted = state.completed.some((t) => t.timerId === shortTimerId);
    assert(state.cancelled.some((t) => t.timerId === runningTimerId), 'list_temporal_state groups the cancelled timer under "cancelled"');
    assert(state.running.length === 0, 'no timers remain running for user-a after cancel + completion');
  });
  assert(sawCompleted, 'pollTick flips a due timer to completed');
}

// --- RLS scoping: user-b never sees user-a's timers ---
await db.withUserScope('user-b', async (session) => {
  const state = await registry.get('list_temporal_state').handler({}, { userId: 'user-b', db: session });
  assert(state.running.length === 0 && state.completed.length === 0 && state.cancelled.length === 0, "user-b's list_temporal_state sees none of user-a's timers");
});

// --- schedule_routine: every schedule kind, and the timezone default ---
let onceJobId;
let dailyJobId;
let cronJobId;
let intervalJobId;
await db.withUserScope('user-a', async (session) => {
  const once = await registry.get('schedule_routine').handler(
    { title: 'Take out trash', scheduleKind: 'once', runAt: new Date(Date.now() - 1000).toISOString() },
    { userId: 'user-a', db: session },
  );
  assert(once.status === 'active' && once.timezone === 'America/Los_Angeles', 'a "once" job defaults timezone from workspace_timezone');
  onceJobId = once.jobId;

  const daily = await registry.get('schedule_routine').handler(
    { title: 'Morning standup', scheduleKind: 'daily', timeOfDay: '08:30' },
    { userId: 'user-a', db: session },
  );
  assert(daily.scheduleKind === 'daily' && daily.timeOfDay === '08:30', 'a "daily" job stores its time_of_day');
  assert(daily.cronExpression === null && daily.intervalSeconds === null, 'a "daily" job leaves the other kinds\' fields null');
  dailyJobId = daily.jobId;

  const cron = await registry.get('schedule_routine').handler(
    { title: 'Weekly review', scheduleKind: 'cron', cronExpression: '0 9 * * 1' },
    { userId: 'user-a', db: session },
  );
  assert(cron.scheduleKind === 'cron' && cron.cronExpression === '0 9 * * 1', 'a "cron" job stores its expression');
  assert(cron.scheduleText === 'cron "0 9 * * 1" America/Los_Angeles', 'a cron job reports the expression and zone it will actually fire in');
  const cronNext = new Date(cron.nextRunAt);
  assert(cronNext.getUTCDay() === 1, 'a cron job\'s first next_run_at lands on the weekday the expression names');
  cronJobId = cron.jobId;

  const interval = await registry.get('schedule_routine').handler(
    { title: 'Six-hourly sweep', scheduleKind: 'interval', intervalSeconds: 21600 },
    { userId: 'user-a', db: session },
  );
  assert(interval.intervalSeconds === 21600, 'an "interval" job stores its cadence');
  assert(interval.scheduleText === 'every 6 hours', 'an interval job says its cadence in words');
  intervalJobId = interval.jobId;

  // A kind missing its own field is rejected with a message naming what is missing, before any SQL.
  for (const [args, label] of [
    [{ title: 'no time', scheduleKind: 'daily' }, 'daily without timeOfDay'],
    [{ title: 'no expr', scheduleKind: 'cron' }, 'cron without cronExpression'],
    [{ title: 'no cadence', scheduleKind: 'interval' }, 'interval without intervalSeconds'],
    [{ title: 'too fast', scheduleKind: 'interval', intervalSeconds: 5 }, 'an interval below the one-minute floor'],
  ]) {
    let threw = false;
    try {
      await registry.get('schedule_routine').handler(args, { userId: 'user-a', db: session });
    } catch {
      threw = true;
    }
    assert(threw, `${label} is rejected rather than stored`);
  }

  // A cron expression that cannot ever match (31 February) is rejected at creation, not silently
  // stored as a job that never fires.
  let threwNever = false;
  try {
    await registry.get('schedule_routine').handler(
      { title: 'Impossible', scheduleKind: 'cron', cronExpression: '0 0 31 2 *' },
      { userId: 'user-a', db: session },
    );
  } catch (err) {
    threwNever = /never matches/.test(String(err));
  }
  assert(threwNever, 'a cron expression that never matches is refused at creation with a message saying so');

  let threwMissingFields = false;
  try {
    await registry.get('schedule_routine').handler(
      { title: 'nope', scheduleKind: 'once', runAt: new Date().toISOString(), classification: 'agent_routine' },
      { userId: 'user-a', db: session },
    );
  } catch {
    threwMissingFields = true;
  }
  assert(threwMissingFields, 'agent_routine requires instructions + linkedChatId');

  const routine = await registry.get('schedule_routine').handler(
    {
      title: 'Morning news digest',
      scheduleKind: 'cron',
      cronExpression: '0 7 * * 1-5',
      classification: 'agent_routine',
      instructions: 'Summarize the morning news and send a notification.',
      linkedChatId: 'chat-1',
    },
    { userId: 'user-a', db: session },
  );
  assert(routine.classification === 'agent_routine', 'agent_routine jobs can be created given instructions + linkedChatId');
  assert(routine.instructions === 'Summarize the morning news and send a notification.', 'agent_routine stores its instructions');
  assert(routine.maxRunsPerDay === 5 && routine.maxTokensPerDay === 50000, 'agent_routine defaults its per-job caps when omitted');
});

// --- jobPoll: 'once' completes, a recurring job recomputes next_run_at forward, no provider
// configured (state still advances, nothing errors, nothing is delivered) ---
const noNotificationSettings = { get: async () => undefined };
await pollJobsTick(db, undefined, noNotificationSettings);
await db.withUserScope('user-a', async (session) => {
  const state = await registry.get('list_temporal_state').handler({}, { userId: 'user-a', db: session });
  const firedOnce = state.recentlyFiredAlarms.find((a) => a.jobId === onceJobId);
  assert(firedOnce && firedOnce.status === 'completed', 'a due "once" alarm fires and completes, not recur');
  assert(firedOnce.lastOutcome === 'fired', 'the firing records an outcome on the row');
  assert(!state.upcomingAlarms.some((a) => a.jobId === onceJobId), 'a completed "once" alarm no longer appears as upcoming');
  assert(state.upcomingAlarms.some((a) => a.jobId === dailyJobId), 'the not-yet-due "daily" alarm stays upcoming');
});
assert(fakePool.notificationLogs.length === 0, 'firing an alarm with no NotificationProvider configured delivers nothing (and does not throw)');

// --- jobPoll: a due alarm WITH a NotificationProvider configured actually delivers ---
{
  const sent = [];
  const stubProvider = { async send(serverUrl, params) { sent.push({ serverUrl, ...params }); return { ok: true }; } };
  const notifyEnabledSettings = {
    async get(key) {
      if (key === 'notifications_enabled') return 'true';
      if (key === 'ntfy_server_url') return 'https://ntfy.example.com';
      return 'America/Los_Angeles';
    },
  };

  let deliveredJobId;
  await db.withUserScope('user-a', async (session) => {
    const job = await registry.get('schedule_routine').handler(
      { title: 'The current time is 12:25', scheduleKind: 'once', runAt: new Date(Date.now() - 1000).toISOString() },
      { userId: 'user-a', db: session },
    );
    deliveredJobId = job.jobId;
  });

  await pollJobsTick(db, stubProvider, notifyEnabledSettings);

  assert(sent.length === 1, 'a fired alarm calls the configured NotificationProvider exactly once');
  assert(sent[0]?.title === 'The current time is 12:25', "the alarm's title becomes the notification title");
  assert(fakePool.notificationLogs.some((l) => l.status === 'sent' && l.title === 'The current time is 12:25'), 'the delivery is written to notification_logs with status "sent"');

  await db.withUserScope('user-a', async (session) => {
    const state = await registry.get('list_temporal_state').handler({}, { userId: 'user-a', db: session });
    const fired = state.recentlyFiredAlarms.find((a) => a.jobId === deliveredJobId);
    assert(fired && fired.status === 'completed', "the alarm's own status still advances alongside delivery");
    assert(fired.lastOutput === null, 'a successful delivery leaves no failure note on the row');
  });
}

// --- a delivery failure is recorded on the row, and the job still counts as fired ---
{
  const failingProvider = { async send() { throw new Error('ntfy unreachable'); } };
  const notifyEnabledSettings = {
    async get(key) {
      if (key === 'notifications_enabled') return 'true';
      if (key === 'ntfy_server_url') return 'https://ntfy.example.com';
      return 'America/Los_Angeles';
    },
  };

  let jobId;
  await db.withUserScope('user-a', async (session) => {
    const job = await registry.get('schedule_routine').handler(
      { title: 'Push will fail', scheduleKind: 'once', runAt: new Date(Date.now() - 1000).toISOString() },
      { userId: 'user-a', db: session },
    );
    jobId = job.jobId;
  });

  await pollJobsTick(db, failingProvider, notifyEnabledSettings);

  const job = fakePool.jobs.find((j) => j.job_id === jobId);
  assert(job.last_outcome === 'fired', 'an alarm that fired but could not be pushed is still recorded as fired');
  assert(/ntfy unreachable/.test(job.last_output ?? ''), 'the delivery failure is kept next to the outcome, so "it rang but nothing arrived" is visible');
}

// --- an expired alarm completes without delivering ---
{
  const sent = [];
  const stubProvider = { async send(serverUrl, params) { sent.push(params); return { ok: true }; } };

  let jobId;
  await db.withUserScope('user-a', async (session) => {
    const job = await registry.get('schedule_routine').handler(
      {
        title: 'Expired reminder',
        scheduleKind: 'daily',
        timeOfDay: '08:30',
        expiresAt: new Date(Date.now() + 25 * 3600 * 1000).toISOString(),
      },
      { userId: 'user-a', db: session },
    );
    jobId = job.jobId;
    // Force it due and already expired, which is the state a long outage leaves behind.
    const stored = fakePool.jobs.find((j) => j.job_id === jobId);
    stored.next_run_at = new Date(Date.now() - 1000).toISOString();
    stored.expires_at = new Date(Date.now() - 500).toISOString();
  });
  const before = sent.length;
  await pollJobsTick(db, stubProvider, { get: async (k) => (k === 'notifications_enabled' ? 'true' : k === 'ntfy_server_url' ? 'https://ntfy.example.com' : 'America/Los_Angeles') });

  const stored = fakePool.jobs.find((j) => j.job_id === jobId);
  assert(stored.status === 'completed' && stored.last_outcome === 'expired', 'an expired alarm completes with an "expired" outcome');
  assert(sent.length === before, 'an expired alarm delivers nothing');
}

// --- schedule_routine: cancel/reactivate by jobId ---
await db.withUserScope('user-a', async (session) => {
  const cancelled = await registry.get('schedule_routine').handler({ jobId: dailyJobId, status: 'cancelled' }, { userId: 'user-a', db: session });
  assert(cancelled.found === true && cancelled.status === 'cancelled', 'schedule_routine cancels an existing job by id');

  const reactivated = await registry.get('schedule_routine').handler({ jobId: dailyJobId, status: 'active' }, { userId: 'user-a', db: session });
  assert(reactivated.status === 'active', 'schedule_routine reactivates a cancelled job');
});
assert(cronJobId && intervalJobId, 'the cron and interval jobs created above both exist');

// --- nextDailyOccurrence: correctly adjusts across a DST transition (America/New_York, 2026-03-08) ---
{
  const beforeDst = nextDailyOccurrence('08:30', 'America/New_York', new Date('2026-03-07T00:00:00Z'));
  assert(beforeDst.toISOString() === '2026-03-07T13:30:00.000Z', '8:30 AM EST (pre-DST) is 13:30 UTC');

  const afterDst = nextDailyOccurrence('08:30', 'America/New_York', new Date('2026-03-09T00:00:00Z'));
  assert(afterDst.toISOString() === '2026-03-09T12:30:00.000Z', '8:30 AM EDT (post-DST) is 12:30 UTC — the offset shifted by an hour');
}

// --- cron arithmetic: weekly, monthly, business hours, and both DST edges ---
{
  const weekly = nextCronOccurrence('0 9 * * 1', 'America/New_York', new Date('2026-11-25T00:00:00Z'));
  assert(weekly.toISOString() === '2026-11-30T14:00:00.000Z', 'a Monday 09:00 New York expression finds the following Monday');

  const monthly = nextCronOccurrence('0 8 1 * *', 'UTC', new Date('2026-11-25T00:00:00Z'));
  assert(monthly.toISOString() === '2026-12-01T08:00:00.000Z', 'a first-of-the-month expression finds the next month');

  const businessHours = nextCronOccurrence('*/30 9-17 * * 1-5', 'Asia/Singapore', new Date('2026-11-25T00:00:00Z'));
  assert(businessHours.toISOString() === '2026-11-25T01:00:00.000Z', 'a half-hourly business-hours expression starts at 09:00 Singapore (01:00 UTC)');

  // 2026-03-08 is the US spring-forward: 02:30 does not exist, so that day has no firing at all.
  const skipped = nextCronOccurrence('30 2 * * *', 'America/New_York', new Date('2026-03-07T12:00:00Z'));
  assert(skipped.toISOString() === '2026-03-09T06:30:00.000Z', 'a wall clock the zone skips fires the next day instead of being invented');

  // 2026-11-01 is the US fall-back: 01:30 happens twice, and it fires once.
  const oncePerYear = nextCronOccurrence('30 1 * * *', 'America/New_York', new Date('2026-11-01T00:00:00Z'));
  const second = nextCronOccurrence('30 1 * * *', 'America/New_York', oncePerYear);
  assert(oncePerYear.toISOString() === '2026-11-01T05:30:00.000Z', 'the first 01:30 on a fall-back day is the EDT occurrence');
  assert(second.toISOString() === '2026-11-02T06:30:00.000Z', 'the repeated 01:30 does not fire a second time that day');
}

if (process.exitCode) {
  console.error('\ntemporal verification FAILED');
  process.exit(1);
}
console.log('\ntemporal verification passed');

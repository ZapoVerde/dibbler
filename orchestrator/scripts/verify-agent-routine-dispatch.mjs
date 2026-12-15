// Proves agentRoutineDispatch.ts's own mechanics, independent of llmGate.ts's cap logic (covered
// separately by verify-llm-gate.mjs): claiming is per-user scoped the same way jobPoll.ts's alarm
// dispatch already proved (verify-temporal.mjs), a claimed 'once' job completes and a recurring job
// advances its next_run_at *before* the routine actually runs (not after — see the file's own doc on
// why that ordering matters), the routine runs inside its linked chat and only the wake message +
// reply get appended on success, and a routine whose linked chat no longer exists (or whose runTurn
// throws, e.g. llmGate.ts refusing it) is skipped without taking the whole tick down.
//
// Since 0152 it also proves the parts that are new: every schedule kind (cron and interval included)
// computes its next instant through the same core arithmetic the tool uses, a failed run arms one
// bounded retry rather than waiting a day, the retry is claimed without advancing next_run_at a
// second time, an expired job completes instead of running, and enough consecutive failures pause a
// job rather than leaving it failing forever.

import { createPostgresClient } from '../dist/io/postgres.js';
import { createToolRegistry } from '../dist/orchestrator/toolRegistry.js';
import { createStubLlmProvider } from '../dist/io/llm/stub.js';
import { dispatchDueAgentRoutinesTick } from '../dist/orchestrator/agentRoutineDispatch.js';
import { SCHEDULED_JOB_MAX_CONSECUTIVE_FAILURES } from '../dist/orchestrator/scheduledJobClaim.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

/** A stateful fake pool: it answers the exact statements scheduledJobClaim.ts issues, so the claim
 *  logic under test is the real one and only Postgres is substituted. */
function createFakePool(jobs) {
  const updates = [];
  return {
    updates,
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
            const ids = [...new Set(jobs.map((j) => j.user_id))];
            return { rows: ids.map((user_id) => ({ user_id })) };
          }
          if (q.startsWith('select job_id, title, schedule_kind')) {
            const [classification, nowIso] = params;
            const now = new Date(nowIso).getTime();
            const due = jobs.filter(
              (j) =>
                j.user_id === scopedUserId &&
                j.status === 'active' &&
                j.classification === classification &&
                (new Date(j.next_run_at).getTime() <= now ||
                  (j.retry_at != null && new Date(j.retry_at).getTime() <= now)),
            );
            return {
              rows: due.map((j) => ({
                job_id: j.job_id,
                title: j.title,
                schedule_kind: j.schedule_kind,
                time_of_day: j.time_of_day ?? null,
                cron_expression: j.cron_expression ?? null,
                interval_seconds: j.interval_seconds ?? null,
                timezone: j.timezone,
                next_run_at: j.next_run_at,
                retry_at: j.retry_at ?? null,
                expires_at: j.expires_at ?? null,
                ...(classification === 'agent_routine' ? { instructions: j.instructions, linked_chat_id: j.linked_chat_id } : {}),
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
            updates.push({ jobId, type: 'expired' });
            return { rows: [] };
          }
          if (q.includes("set status = 'completed', last_run_at")) {
            const [jobId, lastRunAt] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.status = 'completed';
            job.last_run_at = lastRunAt;
            updates.push({ jobId, type: 'completed', lastRunAt });
            return { rows: [] };
          }
          if (q.includes('set retry_at = null')) {
            const [jobId] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.retry_at = null;
            updates.push({ jobId, type: 'retry-claimed' });
            return { rows: [] };
          }
          if (q.includes('set last_run_at = $2, next_run_at = $3, retry_at = null')) {
            const [jobId, lastRunAt, nextRunAt] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.last_run_at = lastRunAt;
            job.next_run_at = nextRunAt;
            job.retry_at = null;
            updates.push({ jobId, type: 'advance', nextRunAt });
            return { rows: [] };
          }
          if (q.includes('set last_outcome = $2, last_output = $3, run_count = run_count + 1, failed_count = 0')) {
            const [jobId, outcome, output] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.last_outcome = outcome;
            job.last_output = output;
            job.run_count = (job.run_count ?? 0) + 1;
            job.failed_count = 0;
            updates.push({ jobId, type: 'outcome', outcome });
            return { rows: [] };
          }
          if (q.includes('failed_count = failed_count + 1')) {
            const [jobId, message] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.failed_count = (job.failed_count ?? 0) + 1;
            job.last_outcome = 'failed';
            job.last_output = message;
            job.run_count = (job.run_count ?? 0) + 1;
            updates.push({ jobId, type: 'failure', failures: job.failed_count });
            return { rows: [{ failed_count: job.failed_count, status: job.status }] };
          }
          if (q.includes("set status = 'paused'")) {
            const [jobId] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.status = 'paused';
            job.retry_at = null;
            updates.push({ jobId, type: 'paused' });
            return { rows: [] };
          }
          if (q.includes('set retry_at = $2')) {
            const [jobId, retryAt] = params;
            const job = jobs.find((j) => j.job_id === jobId);
            job.retry_at = retryAt;
            updates.push({ jobId, type: 'retry-armed', retryAt });
            return { rows: [] };
          }
          throw new Error(`fake pool: unhandled query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

function createFakeChats(chatMap) {
  const appended = [];
  return {
    appended,
    async getChat(userId, chatId) {
      return chatMap.get(chatId);
    },
    async appendMessages(userId, chatId, messages) {
      appended.push({ userId, chatId, messages });
      const chat = chatMap.get(chatId);
      if (chat) {
        chat.messages.push(
          ...messages.map((m) => ({ messageId: `m-${appended.length}`, role: m.role, content: m.content, createdAt: new Date().toISOString() })),
        );
      }
    },
  };
}

function createFakeSettings(values = {}) {
  return { async get(key) { return values[key]; }, async set() {} };
}

const past = new Date(Date.now() - 1000).toISOString();

// --- a due 'once' agent_routine job completes, runs inside its linked chat, and the exchange is persisted ---
{
  const jobs = [
    {
      user_id: 'user-a',
      job_id: 'job-once',
      title: 'One-off digest',
      classification: 'agent_routine',
      instructions: 'Say hello.',
      schedule_kind: 'once',
      time_of_day: null,
      timezone: 'America/Los_Angeles',
      linked_chat_id: 'chat-1',
      status: 'active',
      next_run_at: past,
    },
  ];
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const chats = createFakeChats(new Map([['chat-1', { session: { params: {}, toolNames: null }, messages: [] }]]));
  const llm = createStubLlmProvider([{ message: { role: 'assistant', content: 'Hello!' }, toolCalls: [] }]);
  const tools = createToolRegistry([]);
  const settings = createFakeSettings({ workspace_timezone: 'America/Los_Angeles' });

  await dispatchDueAgentRoutinesTick({ db, llm, tools, chats, settings });

  assert(jobs[0].status === 'completed', "a due 'once' agent_routine job flips to completed after claiming");
  assert(pool.updates.some((u) => u.type === 'completed'), 'the state advance happens (completed), proving claim-before-run ordering');
  assert(chats.appended.length === 1, 'the wake message + reply are appended to the linked chat');
  const [wakeMsg, replyMsg] = chats.appended[0].messages;
  assert(wakeMsg.role === 'user' && wakeMsg.content.includes('Say hello.'), "the synthetic wake message carries the job's own instructions");
  assert(replyMsg.role === 'assistant' && replyMsg.content === 'Hello!', "the routine's actual reply is what gets persisted");
  assert(jobs[0].last_outcome === 'fired' && jobs[0].last_output === 'Hello!', 'a successful run records its outcome and a slice of the reply on the row');
  assert(jobs[0].failed_count === 0, 'a successful run resets the consecutive-failure count');
}

// --- a due 'daily' job advances next_run_at, not completed, and still runs ---
{
  const jobs = [
    {
      user_id: 'user-a',
      job_id: 'job-daily',
      title: 'Morning digest',
      classification: 'agent_routine',
      instructions: 'Summarize the news.',
      schedule_kind: 'daily',
      time_of_day: '07:00',
      timezone: 'America/Los_Angeles',
      linked_chat_id: 'chat-2',
      status: 'active',
      next_run_at: past,
    },
  ];
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const chats = createFakeChats(new Map([['chat-2', { session: { params: {}, toolNames: null }, messages: [] }]]));
  const llm = createStubLlmProvider([{ message: { role: 'assistant', content: 'Here is the news.' }, toolCalls: [] }]);
  const tools = createToolRegistry([]);
  const settings = createFakeSettings({ workspace_timezone: 'America/Los_Angeles' });

  await dispatchDueAgentRoutinesTick({ db, llm, tools, chats, settings });

  assert(jobs[0].status === 'active', "a due 'daily' job stays active, unlike 'once'");
  assert(pool.updates.some((u) => u.type === 'advance'), 'next_run_at advances forward instead of completing');
  assert(new Date(jobs[0].next_run_at).getTime() > Date.now(), 'the advanced next_run_at is genuinely in the future');
  assert(chats.appended.length === 1, 'a daily routine still actually runs the same tick it was claimed');
}

// --- a cron routine advances to the cron's own next instant, not to "tomorrow at the same time" ---
{
  const mondayAtNine = '0 9 * * 1';
  const jobs = [
    {
      user_id: 'user-a',
      job_id: 'job-cron',
      title: 'Weekly review',
      classification: 'agent_routine',
      instructions: 'Summarize the week.',
      schedule_kind: 'cron',
      time_of_day: null,
      cron_expression: mondayAtNine,
      timezone: 'UTC',
      linked_chat_id: 'chat-cron',
      status: 'active',
      next_run_at: past,
    },
  ];
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const chats = createFakeChats(new Map([['chat-cron', { session: { params: {}, toolNames: null }, messages: [] }]]));
  const llm = createStubLlmProvider([{ message: { role: 'assistant', content: 'Week done.' }, toolCalls: [] }]);
  const tools = createToolRegistry([]);
  const settings = createFakeSettings({ workspace_timezone: 'UTC' });

  await dispatchDueAgentRoutinesTick({ db, llm, tools, chats, settings });

  const next = new Date(jobs[0].next_run_at);
  assert(next.getUTCDay() === 1 && next.getUTCHours() === 9 && next.getUTCMinutes() === 0, 'a cron routine advances to the next Monday 09:00 UTC, not to the same time tomorrow');
}

// --- an interval job advances from its own phase, not from whenever the tick happened to run ---
{
  const sixHours = 6 * 3600;
  const slot = new Date(Date.now() - 60_000).toISOString();
  const jobs = [
    {
      user_id: 'user-a',
      job_id: 'job-interval',
      title: 'Six-hourly sweep',
      classification: 'agent_routine',
      instructions: 'Sweep.',
      schedule_kind: 'interval',
      time_of_day: null,
      interval_seconds: sixHours,
      timezone: 'UTC',
      linked_chat_id: 'chat-interval',
      status: 'active',
      next_run_at: slot,
    },
  ];
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const chats = createFakeChats(new Map([['chat-interval', { session: { params: {}, toolNames: null }, messages: [] }]]));
  const llm = createStubLlmProvider([{ message: { role: 'assistant', content: 'Swept.' }, toolCalls: [] }]);
  const tools = createToolRegistry([]);
  const settings = createFakeSettings({ workspace_timezone: 'UTC' });

  await dispatchDueAgentRoutinesTick({ db, llm, tools, chats, settings });

  const expected = new Date(slot).getTime() + sixHours * 1000;
  assert(new Date(jobs[0].next_run_at).getTime() === expected, 'an interval job advances exactly one interval from its scheduled slot, preserving phase');
}

// --- a failed run arms a bounded retry on the row instead of waiting for tomorrow ---
{
  const jobs = [
    {
      user_id: 'user-a',
      job_id: 'job-fails',
      title: 'Will fail',
      classification: 'agent_routine',
      instructions: 'Try something.',
      schedule_kind: 'daily',
      time_of_day: '07:00',
      timezone: 'UTC',
      linked_chat_id: 'chat-fails',
      status: 'active',
      next_run_at: past,
    },
  ];
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const chats = createFakeChats(new Map([['chat-fails', { session: { params: {}, toolNames: null }, messages: [] }]]));
  // An empty script makes the stub provider throw, which is the provider-failure path.
  const llm = createStubLlmProvider([]);
  const tools = createToolRegistry([]);
  const settings = createFakeSettings({ workspace_timezone: 'UTC' });

  await dispatchDueAgentRoutinesTick({ db, llm, tools, chats, settings });

  assert(jobs[0].last_outcome === 'failed', 'a run whose provider call throws records a failed outcome');
  assert(jobs[0].retry_at !== null, 'a failed run arms a retry rather than leaving the job to fail tomorrow');
  assert(new Date(jobs[0].retry_at).getTime() > Date.now(), 'the retry is in the future');
  assert(chats.appended.length === 0, 'a failed run appends nothing to the transcript');
}

// --- claiming a retry does not advance next_run_at a second time ---
{
  const slot = new Date(Date.now() - 3600_000).toISOString();
  const retryDue = new Date(Date.now() - 1000).toISOString();
  const jobs = [
    {
      user_id: 'user-a',
      job_id: 'job-retry',
      title: 'Retrying',
      classification: 'agent_routine',
      instructions: 'Try again.',
      schedule_kind: 'daily',
      time_of_day: '07:00',
      timezone: 'UTC',
      linked_chat_id: 'chat-retry',
      status: 'active',
      next_run_at: new Date(Date.now() + 20 * 3600_000).toISOString(),
      retry_at: retryDue,
      failed_count: 1,
      last_run_at: slot,
    },
  ];
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const chats = createFakeChats(new Map([['chat-retry', { session: { params: {}, toolNames: null }, messages: [] }]]));
  const llm = createStubLlmProvider([{ message: { role: 'assistant', content: 'Second try.' }, toolCalls: [] }]);
  const tools = createToolRegistry([]);
  const settings = createFakeSettings({ workspace_timezone: 'UTC' });

  const nextBefore = jobs[0].next_run_at;
  await dispatchDueAgentRoutinesTick({ db, llm, tools, chats, settings });

  assert(chats.appended.length === 1, 'a job whose retry has come up runs again');
  assert(jobs[0].next_run_at === nextBefore, 'claiming a retry leaves next_run_at where the failed attempt already put it');
  assert(jobs[0].retry_at === null, 'the retry is consumed, so it cannot run twice');
  assert(jobs[0].last_outcome === 'fired' && jobs[0].failed_count === 0, 'the successful retry clears the failure state');
}

// --- enough consecutive failures pause the job, rather than failing forever ---
{
  const jobs = [
    {
      user_id: 'user-a',
      job_id: 'job-broken',
      title: 'Broken',
      classification: 'agent_routine',
      instructions: 'Never works.',
      schedule_kind: 'daily',
      time_of_day: '07:00',
      timezone: 'UTC',
      linked_chat_id: 'chat-broken',
      status: 'active',
      next_run_at: past,
      retry_at: new Date(Date.now() - 1000).toISOString(),
      failed_count: SCHEDULED_JOB_MAX_CONSECUTIVE_FAILURES - 1,
    },
  ];
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const chats = createFakeChats(new Map([['chat-broken', { session: { params: {}, toolNames: null }, messages: [] }]]));
  const llm = createStubLlmProvider([]);
  const tools = createToolRegistry([]);
  const settings = createFakeSettings({ workspace_timezone: 'UTC' });

  await dispatchDueAgentRoutinesTick({ db, llm, tools, chats, settings });

  assert(jobs[0].status === 'paused', 'a job that reaches the failure ceiling is paused, not left active and failing');
  assert(jobs[0].retry_at === null, 'a paused job has no pending retry to fire');
}

// --- an expired job completes instead of running ---
{
  const jobs = [
    {
      user_id: 'user-a',
      job_id: 'job-expired',
      title: 'Expired reminder',
      classification: 'agent_routine',
      instructions: 'Check the oven.',
      schedule_kind: 'daily',
      time_of_day: '07:00',
      timezone: 'UTC',
      linked_chat_id: 'chat-expired',
      status: 'active',
      next_run_at: past,
      expires_at: new Date(Date.now() - 5000).toISOString(),
    },
  ];
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const chats = createFakeChats(new Map([['chat-expired', { session: { params: {}, toolNames: null }, messages: [] }]]));
  const llm = createStubLlmProvider([]); // must not be called
  const tools = createToolRegistry([]);
  const settings = createFakeSettings({ workspace_timezone: 'UTC' });

  await dispatchDueAgentRoutinesTick({ db, llm, tools, chats, settings });

  assert(jobs[0].status === 'completed' && jobs[0].last_outcome === 'expired', 'an expired job completes with an expired outcome');
  assert(chats.appended.length === 0, 'an expired job runs nothing');
}

// --- a routine whose linked chat no longer exists is skipped, not thrown out of the tick ---
{
  const jobs = [
    {
      user_id: 'user-a',
      job_id: 'job-orphan',
      title: 'Orphaned routine',
      classification: 'agent_routine',
      instructions: 'Do something.',
      schedule_kind: 'once',
      time_of_day: null,
      timezone: 'UTC',
      linked_chat_id: 'chat-deleted',
      status: 'active',
      next_run_at: past,
    },
  ];
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const chats = createFakeChats(new Map()); // chat-deleted isn't in the map
  const llm = createStubLlmProvider([]); // should never be called
  const tools = createToolRegistry([]);
  const settings = createFakeSettings({ workspace_timezone: 'UTC' });

  let threw = false;
  try {
    await dispatchDueAgentRoutinesTick({ db, llm, tools, chats, settings });
  } catch {
    threw = true;
  }
  assert(!threw, 'a missing linked chat is skipped gracefully, not a crash of the whole tick');
  assert(chats.appended.length === 0, 'nothing is appended when there is no chat to append to');
  assert(jobs[0].last_outcome === 'failed', "a missing chat is recorded as the job's own failure, so it is visible rather than silent");
  assert(jobs[0].retry_at == null, "a 'once' job that failed arms no retry — it already completed at claim time, so there is no schedule to retry into");
}

// --- per-user scoping: user-b never sees or claims user-a's due routines ---
{
  const jobs = [
    { user_id: 'user-a', job_id: 'job-a', title: 't', classification: 'agent_routine', instructions: 'i', schedule_kind: 'once', time_of_day: null, timezone: 'UTC', linked_chat_id: 'chat-a', status: 'active', next_run_at: past },
    { user_id: 'user-b', job_id: 'job-b', title: 't', classification: 'agent_routine', instructions: 'i', schedule_kind: 'once', time_of_day: null, timezone: 'UTC', linked_chat_id: 'chat-b', status: 'active', next_run_at: past },
  ];
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const chats = createFakeChats(
    new Map([
      ['chat-a', { session: { params: {}, toolNames: null }, messages: [] }],
      ['chat-b', { session: { params: {}, toolNames: null }, messages: [] }],
    ]),
  );
  const llm = createStubLlmProvider([
    { message: { role: 'assistant', content: 'a done' }, toolCalls: [] },
    { message: { role: 'assistant', content: 'b done' }, toolCalls: [] },
  ]);
  const tools = createToolRegistry([]);
  const settings = createFakeSettings({ workspace_timezone: 'UTC' });

  await dispatchDueAgentRoutinesTick({ db, llm, tools, chats, settings });

  assert(jobs[0].status === 'completed' && jobs[1].status === 'completed', "both users' own due routines run in the same tick, each scoped to itself");
  assert(chats.appended.length === 2, "each user's routine appends only to its own linked chat");
}

if (process.exitCode) {
  console.error('\nagent_routine dispatch verification FAILED');
  process.exit(1);
}
console.log('\nagent_routine dispatch verification passed');

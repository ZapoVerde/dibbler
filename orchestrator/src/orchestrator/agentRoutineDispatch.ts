/**
 * @file orchestrator/src/orchestrator/agentRoutineDispatch.ts
 * @stamp 2026-11-25
 * @architectural-role Stateful Owner — owns the 5-second setInterval timer that runs the scheduled_jobs 'agent_routine' dispatch poll
 * @description
 * The counterpart to plugins/temporal/src/jobPoll.ts's 'alarm' dispatch, but for the
 * classification that job intentionally left untouched. Lives in core rather than
 * plugins/temporal because it needs things a plugin structurally cannot reach: the full
 * ToolRegistry (built in index.ts only after every plugin's own registerTools has already run)
 * and orchestrator/loop.ts's runTurn (a plugin may depend on @dibbler/orchestrator, never the
 * reverse — orchestrator/pluginLoader.ts's own doc) — so index.ts wires this the same tier it
 * wires the HTTP server, not through the plugin loader.
 *
 * Claiming is no longer implemented here: orchestrator/scheduledJobClaim.ts owns the "which rows are
 * due, advance them, and record how the firing went" sequence for both dispatchers, so an alarm and
 * a routine written with the same cron expression cannot drift apart. What remains here is what is
 * specific to a routine — assembling the turn and running it.
 *
 * A routine always runs inside its own linked_chat_id (required at creation —
 * db/migrations/0035_agent_routine_dispatch.sql's scheduled_jobs_routine_fields), never a fresh
 * throwaway session: that's what lets it inherit the chat's own tool allow-list/system
 * prompt/sampling params exactly like a live turn would (mirrors server/httpServer.ts's
 * handleChatCompletions assembly), and what leaves a real, readable transcript of what an
 * unattended run actually did — the workspace's only visibility into it besides the llm_calls
 * audit log (principles.md §11).
 *
 * The wake-up itself is injected as a synthetic 'user' message (LlmMessage has no
 * "system-triggered" role) carrying the job's instructions, clearly labeled as automatic so
 * anyone reading the transcript later can tell it wasn't typed by a workspace member. Persisted
 * to chat_messages only on success — a refused/failed run (llmGate.ts's cap check, or a genuine
 * provider error) leaves no trace in the transcript, just a server log line, a `failed` outcome on
 * the job row, and, for a refusal, an llm_calls row with outcome 'refused'/'error'.
 *
 * A failed run now arms one bounded retry (scheduledJobClaim.ts's recordJobFailure) instead of
 * waiting a full day. That is the point of separating retry_at from next_run_at: a 429 at 07:00
 * should cost one retry, not the workspace's whole briefing.
 *
 * @api-declaration
 * startAgentRoutineDispatchLoop(deps) — begins polling every POLL_INTERVAL_MS
 * dispatchDueAgentRoutinesTick(deps) — one poll cycle, exported so verify scripts can drive it
 *   directly instead of waiting on real wall-clock ticks
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO, LLM IO via runTurn; owns the interval timer)
 *     state_ownership: [the setInterval timer this starts]
 *     external_io:     [Postgres, the LLM via runTurn]
 */

import { log } from '../io/logger.js';
import type { ChatSessionStore } from '../io/chatSessions.js';
import type { LlmMessage, LlmProvider } from '../io/llm/types.js';
import type { OrchestratorSettingsStore } from '../io/orchestratorSettings.js';
import type { PostgresClient } from '../io/postgres.js';
import { formatCurrentDateContext } from '../util/dateContext.js';
import { resolvePromptStackContext } from '../server/promptAssembly/promptStack.js';
import { runTurn } from './loop.js';
import { filterToolRegistry, type ToolRegistry } from './toolRegistry.js';
import { createTurnToolRegistry } from './toolDiscovery.js';
import { buildToolCapabilityNote } from './toolCapabilities.js';
import { recordJobFailure, recordJobOutcome, selectDueJobs, type DueScheduledJob } from './scheduledJobClaim.js';

const POLL_INTERVAL_MS = 5_000;

export interface AgentRoutineDispatchDeps {
  db: PostgresClient;
  llm: LlmProvider;
  tools: ToolRegistry;
  chats: ChatSessionStore;
  settings: OrchestratorSettingsStore;
}

interface UserRow {
  user_id: string;
}

async function runAgentRoutine(deps: AgentRoutineDispatchDeps, userId: string, job: DueScheduledJob): Promise<void> {
  const linkedChatId = job.linked_chat_id!;
  const instructions = job.instructions ?? '';

  // History for the model is text-only (thumbnails are never replayed), so don't fetch them.
  const detail = await deps.chats.getChat(userId, linkedChatId, { includeThumbnails: false });
  if (!detail) {
    log.error('agent_routine dispatch: linked_chat_id no longer exists, skipping', { jobId: job.job_id, chatId: linkedChatId });
    await deps.db.withUserScope(userId, (session) =>
      recordJobFailure(session, job.job_id, 'linked chat no longer exists', new Date()),
    );
    return;
  }

  const sessionParams = detail.session.params;
  // Same shape as a live turn: null means the everyday default set, an array is a hard
  // allow-list. The routine inherits both the chat's tools and its lazy-loading behavior.
  const allowedTools = detail.session.toolNames == null
    ? deps.tools
    : filterToolRegistry(deps.tools, detail.session.toolNames);
  const sessionTools = createTurnToolRegistry(allowedTools, detail.session.toolNames ?? undefined);
  const timezone = (await deps.settings.get('workspace_timezone')) ?? 'UTC';

  const history: LlmMessage[] = detail.messages.map((m) => ({ role: m.role, content: m.content }));
  const wakeMessage: LlmMessage = {
    role: 'user',
    content: `[Automatic — scheduled routine "${job.title}" triggered this, no workspace member typed it]\n\n${instructions}`,
  };

  // A routine runs inside its linked chat, so it must see the same constructed context a live
  // turn would. The wake message joins the conversation before resolution, which means a
  // recent_history slot renders it in the same place a typed user message would sit. A stack that
  // no longer exists falls back to the pre-stack date + system prompt below.
  let systemPrompt = [formatCurrentDateContext(timezone), sessionParams.system].filter(Boolean).join('\n\n');
  let messagesForLlm: LlmMessage[] = [...history, wakeMessage];
  if (detail.session.promptStackId) {
    const resolved = await resolvePromptStackContext({
      db: deps.db,
      settings: deps.settings,
      userId,
      chatId: linkedChatId,
      stackId: detail.session.promptStackId,
      sessionParams,
      messagesForLlm,
      timezone,
    });
    if (resolved) {
      systemPrompt = resolved.systemPrompt;
      messagesForLlm = resolved.messagesForLlm;
    } else {
      log.warn('agent_routine dispatch: linked chat names a missing prompt stack — using pre-stack prompt', {
        jobId: job.job_id,
        chatId: linkedChatId,
      });
    }
  }

  const capabilityNote = buildToolCapabilityNote(sessionTools.catalog());
  if (capabilityNote) systemPrompt = [systemPrompt, capabilityNote].filter(Boolean).join('\n\n');

  log.info('agent_routine dispatch: running', { jobId: job.job_id, userId, chatId: linkedChatId, kind: job.schedule_kind });

  let reply: string;
  try {
    ({ content: reply } = await runTurn({
      userId,
      taskId: job.job_id,
      chatId: linkedChatId,
      taskKind: 'agent_routine',
      messages: messagesForLlm,
      systemPrompt,
      model: sessionParams.model,
      sampling: { temperature: sessionParams.temperature, topP: sessionParams.top_p, maxTokens: sessionParams.max_tokens },
      llm: deps.llm,
      db: deps.db,
      tools: sessionTools,
    }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error('agent_routine dispatch: run failed or was refused', { jobId: job.job_id, err });
    await deps.db.withUserScope(userId, (session) => recordJobFailure(session, job.job_id, message, new Date()));
    return;
  }

  await deps.chats.appendMessages(userId, linkedChatId, [
    { role: 'user', content: wakeMessage.content },
    { role: 'assistant', content: reply },
  ]);
  // One line of the reply is what the deployment sees next to a successful run, so "what did it
  // actually say?" does not require opening the chat. The transcript stays the full record.
  await deps.db.withUserScope(userId, (session) =>
    recordJobOutcome(session, job, reply.slice(0, 500), new Date()),
  );
  log.info('agent_routine dispatch: completed', { jobId: job.job_id });
}

export async function dispatchDueAgentRoutinesTick(deps: AgentRoutineDispatchDeps): Promise<void> {
  const users = await deps.db.withSystemScope((session) => session.query<UserRow>('select user_id from users'));
  for (const { user_id: userId } of users) {
    const due = await deps.db.withUserScope(userId, (session) => selectDueJobs(session, 'agent_routine', new Date()));
    for (const job of due) {
      await runAgentRoutine(deps, userId, job);
    }
  }
}

export function startAgentRoutineDispatchLoop(deps: AgentRoutineDispatchDeps): void {
  const tick = () => {
    dispatchDueAgentRoutinesTick(deps).catch((err) => log.error('agent_routine dispatch tick failed', err));
  };
  tick();
  setInterval(tick, POLL_INTERVAL_MS);
}

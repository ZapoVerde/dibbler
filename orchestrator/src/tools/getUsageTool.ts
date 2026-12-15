/**
 * @file orchestrator/src/tools/getUsageTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — the get_usage tool (token spend, as aggregates)
 * @description
 * Answers "how many tokens did I use", "what did switching models cost", "how much did the
 * household spend this month" from inside a chat, without granting the agent any new Postgres
 * privilege.
 *
 * The SQL agent cannot read `llm_calls` and should not start: that table is RLS-exempt (0035's own
 * note), so a SELECT grant would expose every member's task ids, chat ids, model history and costs
 * to any `run_sql` the model writes. This tool is the narrow alternative — it runs the same read
 * model as GET /v1/usage (io/usage.ts) and returns aggregates only.
 *
 * Three boundaries are enforced here rather than left to the prompt:
 *   - The caller's user id comes from ctx.userId, never from an argument. There is no `user_id`
 *     parameter at all.
 *   - `scope: 'household'` is checked against users.is_admin (0097) on every call, which is the
 *     admin role — and true for everyone while nobody is an admin. A member who is not covered gets
 *     an error, not a silently narrowed report, so the model cannot mistake one for the other.
 *   - `recent` is dropped from the result. The recent-call list carries task labels — chat and
 *     scheduled-job titles — and an aggregate question has no need for them. That keeps the tool's
 *     exposure to "numbers over a range", which is the whole reason it exists instead of a grant.
 *
 * It runs inside the transaction loop.ts already opened for this tool call, so it reads through
 * ctx.db (a DbSession) rather than taking its own client. That matters: getUsageReport would open a
 * second pooled connection nested inside this one.
 *
 * @api-declaration
 * createGetUsageTool({ timezone? }) — the get_usage RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads via ctx.db)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import { buildUsageReport, USAGE_KINDS, type UsageKind, type UsageScope } from '../io/usage.js';
import { isAdminIn } from '../io/users.js';
import type { RegisteredTool } from '../orchestrator/toolRegistry.js';

const DEFAULT_DAYS = 30;
const MAX_DAYS = 365;

export interface GetUsageDeps {
  /** Resolves the deployment IANA zone for the daily buckets. A function rather than the store
   *  itself so this tool has no opinion about where the timezone comes from — coreTools.ts wires
   *  the real settings store, and a verification fixture can answer 'UTC' without constructing
   *  one. Defaults to UTC when omitted, matching getWorkspaceTimezone's own default. */
  timezone?: () => Promise<string>;
}

interface GetUsageArgs {
  days?: number | null;
  kind?: UsageKind;
  scope?: UsageScope;
}

function parseArgs(raw: unknown): GetUsageArgs | string {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return 'expected an object';
  const body = raw as Record<string, unknown>;

  const args: GetUsageArgs = {};
  if (body.days !== undefined && body.days !== null) {
    if (body.days === 'all') {
      args.days = null;
    } else if (typeof body.days === 'number' && Number.isInteger(body.days) && body.days >= 1 && body.days <= MAX_DAYS) {
      args.days = body.days;
    } else {
      return `days must be an integer 1..${MAX_DAYS}, or "all"`;
    }
  }
  if (body.kind !== undefined) {
    if (typeof body.kind !== 'string' || !(USAGE_KINDS as readonly string[]).includes(body.kind)) {
      return `kind must be one of ${USAGE_KINDS.join(', ')}`;
    }
    args.kind = body.kind as UsageKind;
  }
  if (body.scope !== undefined) {
    if (body.scope !== 'user' && body.scope !== 'household') {
      return 'scope must be "user" or "household"';
    }
    args.scope = body.scope;
  }
  return args;
}

export function createGetUsageTool({ timezone }: GetUsageDeps = {}): RegisteredTool {
  return {
    definition: {
      name: 'get_usage',
      description:
        'Report token usage and provider-reported cost for a date range, aggregated by call kind, model and day. Defaults to the caller\'s own calls over the last 30 days. Pass scope="household" to include every workspace member; that is visible to everyone until the deployment flags specific members for it, and fails for an unflagged member once it has. Returns totals only; it cannot list individual calls or chat titles.',
      parameters: {
        type: 'object',
        properties: {
          days: {
            // anyOf rather than type: ['integer','string'] — that array form is JSON Schema draft
            // 2020-12 and several provider tool-schema validators reject it, while anyOf is
            // supported by every adapter here (plugins/recipes' extractRecipeWithLlm already uses it).
            anyOf: [{ type: 'integer', minimum: 1, maximum: MAX_DAYS }, { type: 'string', enum: ['all'] }],
            description: `How many days back to report, 1..${MAX_DAYS}, or "all" for everything. Defaults to ${DEFAULT_DAYS}.`,
          },
          kind: {
            type: 'string',
            enum: [...USAGE_KINDS],
            description: 'Narrow to one call kind: live chat, scheduled agent routines, or system calls with no conversation.',
          },
          scope: {
            type: 'string',
            enum: ['user', 'household'],
            description: 'Whose usage: "user" (default, yourself) or "household" (every member; visible to all until the deployment flags specific members for it).',
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const parsed = parseArgs(args);
      if (typeof parsed === 'string') return { error: parsed };

      const scope = parsed.scope ?? 'user';
      if (scope === 'household' && !(await isAdminIn(ctx.db, ctx.userId))) {
        return { error: 'deployment-wide usage is limited to flagged members' };
      }

      const days = parsed.days === undefined ? DEFAULT_DAYS : parsed.days;
      const to = new Date();
      const from = days === null
        ? new Date('1970-01-01T00:00:00.000Z')
        : new Date(to.getTime() - days * 24 * 60 * 60 * 1000);

      const report = await buildUsageReport(ctx.db, {
        subject: scope === 'household' ? { kind: 'household' } : { kind: 'user', userId: ctx.userId },
        days,
        from,
        to,
        timezone: timezone ? await timezone() : 'UTC',
        ...(parsed.kind ? { kind: parsed.kind } : {}),
      });

      // Aggregates only. `recent` deliberately never leaves io/usage.ts through this tool — see the
      // file header. byUser is meaningful only in the deployment branch and is empty otherwise.
      return {
        scope: report.scope,
        days: report.days,
        from: report.from,
        to: report.to,
        timezone: report.timezone,
        kind: report.kind,
        totals: report.totals,
        byKind: report.byKind,
        byModel: report.byModel,
        ...(report.byUser.length > 0 ? { byUser: report.byUser } : {}),
        byDay: report.byDay,
      };
    },
  };
}

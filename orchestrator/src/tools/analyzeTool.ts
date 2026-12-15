/**
 * @file orchestrator/src/tools/analyzeTool.ts
 * @stamp 2026-11-04
 * @architectural-role Orchestrator — the analyze_data tool
 * @description
 * One call, three deterministic steps: read a bounded dataset through the agent's read-only SQL
 * identity, run model-authored Python against that CSV in the isolated sandbox, and persist any
 * output files as user-scoped artifacts. The model writes the question as SQL and the computation
 * as Python; neither ever holds a credential, and the sandbox never opens a database connection.
 *
 * This is deliberately not a general code interpreter. The SQL is forced through a SELECT/WITH
 * envelope and a `SET TRANSACTION READ ONLY` transaction, the dataset is capped, and the sandbox
 * has no network and no secrets. The model cannot use Python to escape the tool surface it already
 * has; it can only compute over rows it was allowed to read.
 *
 * The tool exists only when the sandbox is configured and the agent identity is available
 * (coreTools.ts). Offering it otherwise would be a capability the model could call and only get an
 * error from — the fail-closed shape run_sql already uses.
 *
 * @api-declaration
 * createAnalyzeTool({ agentDb, db, python, artifacts }) — the analyze_data RegisteredTool.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads/writes, the python-sandbox HTTP service)
 *     state_ownership: []
 *     external_io:     [Postgres (agent read-only + app audit), python-sandbox, artifact store]
 */

import { getCallContext } from '../io/llm/callContext.js';
import { log } from '../io/logger.js';
import type { PostgresClient } from '../io/postgres.js';
import type { ArtifactStore } from '../io/analysis/artifactStore.js';
import type { PythonSandboxClient } from '../io/analysis/pythonSandboxClient.js';
import type { RegisteredTool } from '../orchestrator/toolRegistry.js';
import { assertReadOnlyQuery, boundReadOnlyQuery, rowsToCsv } from '../util/analysisSql.js';

const MAX_CODE_CHARS = 20_000;
const MAX_STDOUT_FOR_MODEL = 20_000;
const MAX_AUDIT_ERROR_CHARS = 2_000;
const SANDBOX_TIMEOUT_MS = 30_000;

export interface AnalyzeToolDeps {
  agentDb: PostgresClient;
  db: PostgresClient;
  python: PythonSandboxClient;
  artifacts: ArtifactStore;
}

interface AnalyzeArgs {
  sql: string;
  python: string;
}

function isAnalyzeArgs(value: unknown): value is AnalyzeArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.sql === 'string' && v.sql.trim() !== '' && typeof v.python === 'string' && v.python.trim() !== '';
}

function safeArtifactName(name: string, fallback: string): string {
  const base = name.split(/[\\/]/).pop() ?? fallback;
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  return cleaned.slice(0, 120) || fallback;
}

function markdownForArtifact(filename: string, artifactId: string, mimeType: string): string {
  if (mimeType.startsWith('image/')) return `![${filename}](artifact://${artifactId})`;
  return `[${filename}](artifact://${artifactId})`;
}

const CHART_KEYS = ['mark', 'layer', 'facet', 'hconcat', 'vconcat', 'concat', 'repeat', 'spec'];

/** A `.vl.json` file becomes a chart fence only when it is shaped like a chart at all and does not
 *  name a remote dataset. The frontend sanitizer is still the real gate; this exists so a broken
 *  or remote spec is returned as a downloadable file rather than appended to the answer as a chart
 *  that will only show an error. */
function chartFenceFromSpec(text: string): string | undefined {
  let spec: unknown;
  try {
    spec = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) return undefined;
  const record = spec as Record<string, unknown>;
  if (!CHART_KEYS.some((key) => key in record)) return undefined;
  const data = record.data;
  if (typeof data === 'object' && data !== null && 'url' in (data as Record<string, unknown>)) return undefined;
  return '```chart\n' + JSON.stringify(spec) + '\n```';
}

export function createAnalyzeTool({ agentDb, db, python, artifacts }: AnalyzeToolDeps): RegisteredTool {
  async function writeRun(
    userId: string,
    chatId: string | null,
    taskId: string,
    code: string,
    sql: string,
  ): Promise<string | undefined> {
    try {
      return await db.withUserScope(userId, async (session) => {
        const rows = await session.query<{ run_id: string }>(
          `insert into python_runs (user_id, chat_id, task_id, code, sql, status)
           values ($1, $2, $3, $4, $5, 'attempted')
           returning run_id`,
          [userId, chatId, taskId, code.slice(0, MAX_CODE_CHARS), sql.slice(0, MAX_CODE_CHARS)],
        );
        return rows[0]?.run_id;
      });
    } catch (err) {
      log.error('analyze_data: python_runs attempt write failed; the run is not recorded', { userId, taskId });
      log.error('analyze_data: audit error detail', err);
      return undefined;
    }
  }

  async function finishRun(
    userId: string,
    runId: string | undefined,
    status: 'succeeded' | 'failed' | 'timeout',
    durationMs: number,
    error: string | undefined,
  ): Promise<void> {
    if (!runId) return;
    try {
      await db.withUserScope(userId, (session) =>
        session.query(
          `update python_runs
              set status = $1, duration_ms = $2, error = $3, finished_at = now()
            where run_id = $4`,
          [status, durationMs, error ? error.slice(0, MAX_AUDIT_ERROR_CHARS) : null, runId],
        ),
      );
    } catch (err) {
      log.error('analyze_data: python_runs outcome write failed; the attempt row remains', { runId });
      log.error('analyze_data: audit error detail', err);
    }
  }

  return {
    definition: {
      name: 'analyze_data',
      description:
        'Run a read-only SQL query, then compute over its result in an isolated Python sandbox (pandas, numpy, scipy, matplotlib, altair, openpyxl). '
        + 'Use this when the answer needs real statistics, a distribution, a forecast, a scenario model, or a custom chart — not for arithmetic you can do with calculate, and not for a simple lookup. '
        + 'The query is available to the program as `data/data.csv`; write files to `output/`. Charts: save `output/chart.svg` or `output/chart.png` (matplotlib) and the tool returns markdown to include; or save `output/chart.vl.json` (an Altair/Vega-Lite spec) and the tool returns a ready `chart` fence. '
        + 'Python has no network and no database access. Datasets are capped at 5,000 rows, and the program has ~30 seconds.',
      parameters: {
        type: 'object',
        properties: {
          sql: {
            type: 'string',
            description:
              'One read-only SELECT/WITH statement. It is wrapped in a LIMIT and run under the agent read-only role. Use explicit column lists and aggregate in SQL where possible.',
          },
          python: {
            type: 'string',
            description:
              'A self-contained Python program. Read `data/data.csv` (pandas is available), print findings to stdout, and write artifacts to `output/`. Do not attempt network access or database connections.',
          },
        },
        required: ['sql', 'python'],
        additionalProperties: false,
      },
    },

    handler: async (args, ctx) => {
      if (!isAnalyzeArgs(args)) {
        return { error: 'analyze_data requires non-empty sql and python strings' };
      }
      if (args.python.length > MAX_CODE_CHARS) {
        return { error: `python exceeds ${MAX_CODE_CHARS} characters` };
      }

      const callCtx = getCallContext();
      const taskId = callCtx?.taskId ?? 'unknown';
      const chatId = callCtx?.chatId ?? null;
      const runId = await writeRun(ctx.userId, chatId, taskId, args.python, args.sql);
      // 1. Read-only dataset. Postgres enforces the read-only transaction; the keyword guard only
      //    gives the model a clearer error before that happens.
      let csv: string;
      let rowCount: number;
      let columns: string[];
      let truncated: boolean;
      try {
        assertReadOnlyQuery(args.sql);
        const result = await agentDb.withUserScope(
          ctx.userId,
          (session) => session.execute<Record<string, unknown>>(boundReadOnlyQuery(args.sql)),
          { readOnly: true },
        );
        const rendered = rowsToCsv(result.rows);
        csv = rendered.csv;
        rowCount = rendered.rowCount;
        columns = rendered.columns;
        truncated = rendered.truncated;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await finishRun(ctx.userId, runId, 'failed', 0, message);
        return { error: `SQL failed: ${message}` };
      }

      // 2. Sandbox execution. No credentials cross this boundary; only the CSV and the program.
      let run;
      try {
        run = await python.run({
          code: args.python,
          datasets: { 'data.csv': csv },
          timeoutMs: SANDBOX_TIMEOUT_MS,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const timedOut = message.toLowerCase().includes('timeout');
        await finishRun(ctx.userId, runId, timedOut ? 'timeout' : 'failed', 0, message);
        return { error: `Python sandbox failed: ${message}` };
      }

      const failed = run.timedOut || (run.exitCode ?? 0) !== 0;
      await finishRun(
        ctx.userId,
        runId,
        run.timedOut ? 'timeout' : failed ? 'failed' : 'succeeded',
        run.durationMs,
        failed ? (run.stderr || `exit ${run.exitCode}`) : undefined,
      );

      // 3. Persist artifacts. A failed run still returns stdout/stderr so the model can fix the
      //    program and try again; files it produced before failing remain available.
      const files: Array<{ artifactId: string; filename: string; mimeType: string; markdown: string }> = [];
      let chartFence: string | undefined;
      for (const file of run.files) {
        try {
          const filename = safeArtifactName(file.name, 'artifact');
          const bytes = Buffer.from(file.base64, 'base64');
          const { artifactId } = await artifacts.save({
            userId: ctx.userId,
            chatId: chatId ?? undefined,
            filename,
            mimeType: file.mimeType,
            bytes,
          });
          if (filename.endsWith('.vl.json')) {
            chartFence = chartFenceFromSpec(bytes.toString('utf8'));
          }
          files.push({
            artifactId,
            filename,
            mimeType: file.mimeType,
            markdown: markdownForArtifact(filename, artifactId, file.mimeType),
          });
        } catch (err) {
          log.error('analyze_data: failed to persist sandbox artifact', err);
        }
      }

      const stdout = run.stdout.length > MAX_STDOUT_FOR_MODEL ? `${run.stdout.slice(0, MAX_STDOUT_FOR_MODEL)}\n[stdout truncated]` : run.stdout;
      const stderr = run.stderr.length > MAX_STDOUT_FOR_MODEL ? `${run.stderr.slice(0, MAX_STDOUT_FOR_MODEL)}\n[stderr truncated]` : run.stderr;

      return {
        ok: !failed,
        timedOut: run.timedOut,
        exitCode: run.exitCode,
        durationMs: run.durationMs,
        dataset: { rows: rowCount, columns, truncated },
        stdout,
        stderr,
        files,
        ...(chartFence ? { chartFence } : {}),
        ...(failed ? { note: 'The program failed. Read stderr, fix the code, and call analyze_data again.' } : {}),
      };
    },

    /** The one place analyze_data knows what its own output should look like in the answer: a
     *  chart fence when the program saved a Vega-Lite spec, or the artifact image markdown when it
     *  saved an image. loop.ts appends this only if the model's reply omitted it. */
    displayHint: (result) => {
      const value = result as {
        chartFence?: unknown;
        files?: Array<{ markdown?: unknown; mimeType?: unknown }>;
      };
      if (typeof value?.chartFence === 'string') return value.chartFence;
      const image = value?.files?.find(
        (file) => typeof file.markdown === 'string' && typeof file.mimeType === 'string' && file.mimeType.startsWith('image/'),
      );
      return typeof image?.markdown === 'string' ? image.markdown : null;
    },
  };
}

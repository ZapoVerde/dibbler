/**
 * @file orchestrator/src/io/analysis/pythonSandboxClient.ts
 * @stamp 2026-11-04
 * @architectural-role IO Wrapper — calls the isolated Python analysis sandbox
 * @description
 * python-sandbox/ (repo root) is a separate, internal-only container, the same shape doc-sandbox
 * established: no published port, no traefik-net, no database credentials, no secrets. It runs the
 * model-authored program and returns stdout/stderr plus a bounded set of named output files.
 *
 * The request is JSON so the shape is inspectable in a log and a verifier can fake the HTTP
 * boundary without a multipart parser. `datasets` are CSV text the orchestrator already produced
 * through the read-only agent SQL path; the sandbox never queries Postgres itself. That separation
 * is the whole security property: arbitrary code runs, but it can only see the rows it was
 * explicitly handed.
 *
 * No retry, deliberately (same reasoning as docSandboxClient.ts): a timeout or a crashed interpreter
 * is not a transient network blip, and retrying a 30-second analysis doubles the user's wait for
 * the same failure. The sandbox enforces its own wall-clock limit; this client's timeout is the
 * last-resort backstop.
 *
 * @api-declaration
 * runPython(input) — resolves to { stdout, stderr, files, durationMs }; throws on transport or
 *   sandbox failure, including an exceeded wall clock.
 *
 * @contract
 *   assertions:
 *     purity:          impure (network IO)
 *     state_ownership: []
 *     external_io:     [the python-sandbox HTTP service]
 */

import { log } from '../logger.js';

const REQUEST_TIMEOUT_MS = 70_000;

export interface PythonRunInput {
  code: string;
  /** name -> CSV text. Names are exposed to the program as files under ./data/. */
  datasets: Record<string, string>;
  /** Wall clock the sandbox should allow the program, before its own hard kill. */
  timeoutMs: number;
}

export interface PythonRunFile {
  name: string;
  mimeType: string;
  /** Base64 — the wire shape keeps binary and text files one code path. */
  base64: string;
}

export interface PythonRunResult {
  stdout: string;
  stderr: string;
  files: PythonRunFile[];
  durationMs: number;
  /** True when the sandbox killed the program at its wall-clock limit. */
  timedOut: boolean;
  /** The child process's exit code; undefined when the sandbox could not report one. */
  exitCode?: number;
}

/** The wire is JSON from another process; a malformed or partial payload must degrade to an
 *  unusable-but-readable result rather than crash the tool with a property access on undefined.
 *  Every field the caller relies on gets a defined default here, at the boundary. */
function normalizePayload(payload: unknown, startedAt: number): PythonRunResult {
  const record = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
  const files = Array.isArray(record.files)
    ? record.files
        .filter((file): file is Record<string, unknown> => typeof file === 'object' && file !== null)
        .filter((file) => typeof file.name === 'string' && typeof file.base64 === 'string')
        .map((file) => ({
          name: file.name as string,
          mimeType: typeof file.mimeType === 'string' ? file.mimeType : 'application/octet-stream',
          base64: file.base64 as string,
        }))
    : [];
  return {
    stdout: typeof record.stdout === 'string' ? record.stdout : '',
    stderr: typeof record.stderr === 'string' ? record.stderr : '',
    files,
    durationMs: typeof record.durationMs === 'number' ? record.durationMs : Date.now() - startedAt,
    timedOut: record.timedOut === true,
    exitCode: typeof record.exitCode === 'number' ? record.exitCode : undefined,
  };
}

export interface PythonSandboxClient {
  run(input: PythonRunInput): Promise<PythonRunResult>;
  /** Whether DIBBLER_PYTHON_SANDBOX_URL is configured — the composition root uses this to decide
   *  whether the tool exists at all, never to offer a tool that would only fail. */
  readonly configured: boolean;
  /** One short /healthz request at boot. `configured` alone proves an env var exists, not that the
   *  container is reachable; an unreachable sandbox should disable the tool rather than offer a
   *  capability whose every call errors. */
  probe(): Promise<boolean>;
}

function sandboxBaseUrl(): string | undefined {
  return process.env.DIBBLER_PYTHON_SANDBOX_URL;
}

export function createPythonSandboxClient(): PythonSandboxClient {
  const baseUrl = sandboxBaseUrl();

  return {
    configured: Boolean(baseUrl),

    async probe() {
      if (!baseUrl) return false;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2_000);
      try {
        const res = await fetch(`${baseUrl}/healthz`, { signal: controller.signal });
        return res.ok;
      } catch {
        return false;
      } finally {
        clearTimeout(timeout);
      }
    },

    async run(input) {
      if (!baseUrl) {
        throw new Error('DIBBLER_PYTHON_SANDBOX_URL is not configured — the Python analysis sandbox is unavailable');
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      const startedAt = Date.now();
      try {
        const res = await fetch(`${baseUrl}/run`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(input),
          signal: controller.signal,
        });
        if (!res.ok) {
          const body = await res.text().catch(() => '');
          throw new Error(`python-sandbox /run returned ${res.status}: ${body}`);
        }
        const payload = await res.json();
        return normalizePayload(payload, startedAt);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          throw new Error(`python-sandbox exceeded the ${REQUEST_TIMEOUT_MS}ms client timeout`);
        }
        log.error('python-sandbox run failed', err);
        throw err;
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

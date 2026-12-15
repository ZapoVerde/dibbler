/**
 * @file plugins/pc-door/src/client.ts
 * @stamp 2026-12-02
 * @architectural-role IO Wrapper — the only place this plugin speaks to the door
 * @description
 * The plugin holds a **door token**, never the PC credential. That is the whole point of the door:
 * a token authenticates this caller to a service that enforces grants, while the credential that
 * can actually reach the PC stays on the host and is visible to nothing that runs a tool.
 *
 * Every call is bounded in two ways the door also enforces from its side: a timeout, because a
 * tool call must not hang a turn on a mount that went away, and a refusal that is returned rather
 * than thrown, because "the door said no" is information the model should see and reason about,
 * not an error that aborts the turn.
 *
 * @api-declaration
 * createDoorClient(resolve) — returns { call, describe }
 * @contract
 *   assertions:
 *     purity:          impure (HTTP)
 *     state_ownership: []
 *     external_io:     [HTTP to pc-door]
 */

export interface DoorConfig {
  readonly baseUrl: string
  readonly token: string
}

export type DoorResult =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: string; readonly status?: number }

const TIMEOUT_MS = 15_000

export function createDoorClient(getConfig: () => Promise<DoorConfig | undefined>) {
  async function request(path: string, init: RequestInit): Promise<DoorResult> {
    const config = await getConfig()
    if (!config) return { ok: false, error: "pc-door is not configured" }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    try {
      const response = await fetch(new URL(path, config.baseUrl), {
        ...init,
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${config.token}`,
          "content-type": "application/json",
          ...(init.headers ?? {}),
        },
      })
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>
      if (!response.ok) {
        return { ok: false, error: typeof body.error === "string" ? body.error : `http-${response.status}`, status: response.status }
      }
      // The door answers { ok, verb, data }. A refused verb answers { ok: false, error }, which is
      // still a 200 from some verbs — so the body's own flag wins over the status.
      if (body.ok === false) return { ok: false, error: String(body.error ?? "refused") }
      return { ok: true, data: body.data ?? body }
    } catch (error) {
      const aborted = (error as Error).name === "AbortError"
      return { ok: false, error: aborted ? "pc-door timed out" : `pc-door unreachable: ${String((error as Error).message)}` }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    call: (verb: string, args: Record<string, unknown>) => request(`/v1/${verb}`, { method: "POST", body: JSON.stringify(args) }),
    describe: () => request("/v1/describe", { method: "GET" }),
  }
}

export type DoorClient = ReturnType<typeof createDoorClient>

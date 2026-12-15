/**
 * @file orchestrator/src/server/connections/parsing/common.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the two shape guards every connection body parser shares
 * @description
 * `record` and `strings` are the only structural helpers the connection-admin parsers need, moved
 * verbatim out of connections/parsing.ts when that file outgrew the §10 budget. `record` narrows
 * an unknown body to a plain object, rejecting null and arrays; `strings` accepts an array only when
 * every member is a string. Both answer undefined rather than throwing, which is what lets every
 * parser fail the same way: the route sees undefined and answers 400.
 *
 * They live in their own module so the five family modules can share one copy instead of each
 * declaring its own and drifting on what counts as a shape-valid body.
 *
 * @api-declaration
 * record(raw) -> Record<string, unknown> | undefined — a plain object, not null or an array
 * strings(raw) -> string[] | undefined — an array whose every member is a string
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export function record(raw: unknown): Record<string, unknown> | undefined {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : undefined;
}

export function strings(raw: unknown): string[] | undefined {
  return Array.isArray(raw) && raw.every((item) => typeof item === 'string') ? (raw as string[]) : undefined;
}

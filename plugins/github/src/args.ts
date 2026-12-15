/**
 * @file plugins/github/src/args.ts
 * @stamp 2026-11-05
 * @architectural-role Pure Function — shared argument validation for GitHub tools
 * @description
 * The read tools each grew their own small type guard; once the write surface added sixteen more
 * handlers, the repo/branch/positive-integer checks were about to be copied sixteen times. These
 * are deliberately tiny predicates, not a schema library: a tool still owns the exact shape it
 * accepts, and this file only holds the checks whose rules must not drift between tools.
 *
 * @api-declaration
 * REPO_PATTERN / OWNER_PATTERN
 * isRepo, isPositiveInteger, isStringArray, isOptionalString
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const OWNER_PATTERN = /^[A-Za-z0-9_.-]+$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isRepo(value: unknown): value is string {
  return typeof value === 'string' && REPO_PATTERN.test(value);
}

export function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

export function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}

export function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === 'boolean';
}

export function isOptionalStringArray(value: unknown): value is string[] | undefined {
  return value === undefined || isStringArray(value);
}

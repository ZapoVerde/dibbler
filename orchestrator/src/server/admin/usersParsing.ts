/**
 * @file orchestrator/src/server/admin/usersParsing.ts
 * @stamp 2026-11-19
 * @architectural-role Pure Function — body parsing and member-label derivation for the admin users routes
 * @description
 * Everything the Users tab's routes derive without touching the world: the request-body parsers for
 * creating and patching a member, the email normaliser they share, the Cloudflare Access selector
 * parser, and the label that tells the members list whether anyone is flagged as an admin.
 *
 * These were interleaved with the handlers in usersRoutes.ts. They live here because each one is
 * input in, derived output out — no request object, no database, no Cloudflare client — and keeping
 * them separate lets the handlers be read as the IO they are.
 *
 * The parsers deliberately answer `undefined` rather than throwing or describing which field was
 * wrong: every caller turns that into the same 400, and the original route never distinguished the
 * cases.
 *
 * The name cap is io/users.ts's MAX_MEMBER_NAME_LENGTH, not a number owned here. It used to be
 * enforced only by the member's own Settings form (server/meRoutes.ts), which let an admin rename
 * someone to a name that member could then never re-save — the same column, two rules. Both
 * writers now read the one constant.
 *
 * @api-declaration
 * MAX_MEMBER_NAME_LENGTH (via io/users.ts) — the cap validName enforces here and meRoutes.ts
 *   enforces on the member's own form
 * normaliseEmail(value) — undefined means "not a usable address" (or the field was omitted),
 *   null means "clear it", a string is the trimmed lowercase address
 * parseCreateBody(raw) — the create payload, or undefined when any field is invalid
 * parseUpdateBody(raw) — a non-empty partial patch, or undefined when empty/invalid
 * describeMembers(users) — { users, openUntilConfigured } for GET /v1/admin/users
 * parseAccessConfigBody(raw) — a non-empty subset of { accountId?, appId?, policyId? }, or undefined
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { MAX_MEMBER_NAME_LENGTH, type UserSummary } from '../../io/users.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The trimmed name, or undefined when it is empty or longer than the one cap both writers share. */
function validName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_MEMBER_NAME_LENGTH) return undefined;
  return trimmed;
}

export function normaliseEmail(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return EMAIL_PATTERN.test(trimmed) ? trimmed.toLowerCase() : undefined;
}

interface CreateBody {
  name: string;
  email: string | null;
  isAdmin: boolean;
  privateSections: boolean;
}

export function parseCreateBody(raw: unknown): CreateBody | undefined {
  const body = (raw ?? {}) as Record<string, unknown>;
  const name = validName(body.name);
  const email = normaliseEmail(body.email);
  if (!name || email === undefined) return undefined;
  if (typeof body.isAdmin !== 'undefined' && typeof body.isAdmin !== 'boolean') return undefined;
  if (typeof body.privateSections !== 'undefined' && typeof body.privateSections !== 'boolean') return undefined;
  return {
    name,
    email: email ?? null,
    isAdmin: body.isAdmin === true,
    privateSections: body.privateSections === true,
  };
}

interface UpdateBody {
  name?: string;
  email?: string | null;
  isAdmin?: boolean;
  privateSections?: boolean;
}

export function parseUpdateBody(raw: unknown): UpdateBody | undefined {
  const body = (raw ?? {}) as Record<string, unknown>;
  const patch: UpdateBody = {};
  let sawAnything = false;

  if (body.name !== undefined) {
    const name = validName(body.name);
    if (name === undefined) return undefined;
    patch.name = name;
    sawAnything = true;
  }
  if (body.email !== undefined) {
    const email = normaliseEmail(body.email);
    if (email === undefined) return undefined;
    patch.email = email;
    sawAnything = true;
  }
  for (const field of ['isAdmin', 'privateSections'] as const) {
    if (body[field] !== undefined) {
      if (typeof body[field] !== 'boolean') return undefined;
      patch[field] = body[field] as boolean;
      sawAnything = true;
    }
  }
  return sawAnything ? patch : undefined;
}

/** The family the Users tab shows: members who can actually authenticate. A member with no email
 *  and no key still gets listed — they may have been created before email was required, and
 *  hiding them would make them unmanageable. */
export function describeMembers(users: UserSummary[]) {
  const anyAdmin = users.some((user) => user.isAdmin);
  return {
    users,
    /** True while nobody is flagged: every member is an admin (io/users.ts's bootstrap rule).
     *  The UI says so rather than implying a restriction is already in force. */
    openUntilConfigured: !anyAdmin,
  };
}

interface AccessConfigBody {
  accountId?: string;
  appId?: string;
  policyId?: string;
}

export function parseAccessConfigBody(raw: unknown): AccessConfigBody | undefined {
  const body = (raw ?? {}) as Record<string, unknown>;
  const parsed: AccessConfigBody = {};
  for (const field of ['accountId', 'appId', 'policyId'] as const) {
    if (body[field] !== undefined) {
      if (typeof body[field] !== 'string') return undefined;
      parsed[field] = (body[field] as string).trim();
    }
  }
  return Object.keys(parsed).length > 0 ? parsed : undefined;
}

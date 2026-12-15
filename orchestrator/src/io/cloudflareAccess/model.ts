/**
 * @file orchestrator/src/io/cloudflareAccess/model.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — Access policy classification, diffing and PUT-body mapping
 * @description
 * The decision layer that used to be half of io/cloudflareAccess.ts, moved verbatim. Plain data
 * in, plain data out: no fetch, no log, no config. That is deliberate, because this is the code
 * that decides whether a sync would leave the Access policy empty — the one mistake that denies
 * every member, including whoever signs in to fix it. A pure function can be reasoned about, and
 * tested, without a Cloudflare account in the loop.
 *
 * A policy PUT replaces the whole policy, so the diff is an explicit step (`planAccessSync`)
 * that a person can be shown before anything is applied. Only the email includes are Dibbler's
 * to change; every other field read back is carried through, but only the fields Cloudflare
 * actually accepts on a PUT (POLICY_WRITABLE_FIELDS) — read-only members such as `id`,
 * `created_at` and `reusable` would be noise or a rejection.
 *
 * An "unmanageable" policy is refused rather than guessed at. If the include list holds a domain
 * or group rule, adding emails there is meaningless and removing one changes nothing — the edge
 * would still admit that person. `planAccessSync` reports that instead of reporting success, and
 * `planWouldLockEveryoneOut` is the separate, deliberately narrow guard for the empty case.
 *
 * @api-declaration
 * describeAccessRule(rule) — pure; classifies one include entry
 * snapshotEmails(snapshot) — pure; the explicit email addresses in a snapshot
 * planAccessSync(desiredEmails, snapshot) — pure; what a push would add/remove, or why it can't
 * planWouldLockEveryoneOut(plan, snapshot) — pure; true when applying would empty the allowlist
 * policyWriteBody(raw, emails) — pure; the PUT body, writable fields only, `include` replaced
 * toSnapshot(policyId, result) — pure; a Cloudflare result body as an AccessPolicySnapshot
 * normaliseEmail(email) — pure; trim + lowercase, the one normalisation rule
 *
 * @contract
 *   assertions:
 *     purity:          pure (no IO; plain data in, plain data out)
 *     state_ownership: []
 *     external_io:     []
 */

import type { AccessPolicySnapshot, AccessRule, AccessSyncPlan } from './types.js';

function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Cloudflare represents each include entry as a single-key object, e.g.
 *  `{ email: { email: 'a@b.com' } }` or `{ email_domain: { domain: 'b.com' } }`. */
export function describeAccessRule(rule: unknown): AccessRule {
  if (rule && typeof rule === 'object') {
    const entry = rule as Record<string, unknown>;
    const keys = Object.keys(entry);
    if (keys.length === 1) {
      const key = keys[0]!;
      const value = entry[key];
      if (key === 'email' && value && typeof value === 'object') {
        const email = (value as Record<string, unknown>).email;
        if (typeof email === 'string') return { kind: 'email', value: normaliseEmail(email) };
      }
      if (key === 'email_domain' && value && typeof value === 'object') {
        const domain = (value as Record<string, unknown>).domain;
        if (typeof domain === 'string') return { kind: 'email_domain', value: domain };
      }
      if (key === 'any_valid_service_token' || key === 'everyone') {
        return { kind: 'other', value: key };
      }
      return { kind: 'other', value: key };
    }
  }
  return { kind: 'other', value: 'unrecognised' };
}

export function snapshotEmails(snapshot: AccessPolicySnapshot): string[] {
  return snapshot.rules.filter((rule) => rule.kind === 'email').map((rule) => rule.value);
}

export function planAccessSync(desiredEmails: string[], snapshot: AccessPolicySnapshot): AccessSyncPlan {
  const desired = [...new Set(desiredEmails.map(normaliseEmail).filter(Boolean))].sort();
  const nonEmail = snapshot.rules.filter((rule) => rule.kind !== 'email');

  if (nonEmail.length > 0) {
    const described = nonEmail.map((rule) => (rule.kind === 'email_domain' ? `domain ${rule.value}` : rule.value));
    return {
      manageable: false,
      reason:
        `This Access policy includes ${described.join(', ')}, not just a list of addresses. `
        + 'Adding or removing an address here would not change who Cloudflare admits, so no change was made. '
        + 'Manage the domain/group rule in the Cloudflare dashboard instead — Dibbler still controls '
        + 'which of those identities resolves to a member.',
      add: [],
      remove: [],
      unchanged: desired,
      emails: desired,
    };
  }

  const current = new Set(snapshotEmails(snapshot));
  const desiredSet = new Set(desired);
  return {
    manageable: true,
    reason: '',
    add: desired.filter((email) => !current.has(email)),
    remove: [...current].filter((email) => !desiredSet.has(email)).sort(),
    unchanged: desired.filter((email) => current.has(email)),
    emails: desired,
  };
}

/** True when applying this plan would leave the Access policy with no address at all. That denies
 *  every member at the edge — including whoever signs in to fix it — so the caller refuses it.
 *  Deliberately narrow: removing *some* addresses is ordinary, and an install that really wants an
 *  empty policy can still do it in the Cloudflare dashboard. */
export function planWouldLockEveryoneOut(plan: AccessSyncPlan, snapshot: AccessPolicySnapshot): boolean {
  return plan.manageable && plan.emails.length === 0 && snapshotEmails(snapshot).length > 0;
}

export function toSnapshot(policyId: string, result: unknown): AccessPolicySnapshot {
  const raw = (result ?? {}) as Record<string, unknown>;
  const include = Array.isArray(raw.include) ? raw.include : [];
  return {
    policyId,
    name: typeof raw.name === 'string' ? raw.name : '',
    rules: include.map(describeAccessRule),
    raw,
  };
}

/** The policy fields a PUT may carry. Everything else Cloudflare returns (`id`, `created_at`,
 *  `updated_at`, `app_count`, `reusable`, …) is read-only, so it is deliberately not echoed back.
 *  `include` is absent because it is the one field this module owns and sets explicitly. */
const POLICY_WRITABLE_FIELDS = [
  'name',
  'decision',
  'require',
  'exclude',
  'session_duration',
  'purpose_justification_required',
  'purpose_justification_prompt',
  'approval_required',
  'approval_groups',
  'isolation_required',
  'connection_rules',
] as const;

export function policyWriteBody(raw: Record<string, unknown>, emails: string[]): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const field of POLICY_WRITABLE_FIELDS) {
    if (raw[field] !== undefined) body[field] = raw[field];
  }
  body.include = emails.map((email) => ({ email: { email: normaliseEmail(email) } }));
  return body;
}

/**
 * @file orchestrator/src/io/cloudflareAccess/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the Cloudflare Access shapes the policy modules exchange
 * @description
 * The declarations that used to sit at the top of io/cloudflareAccess.ts, moved verbatim. Nothing
 * here computes: these are what a policy read returns, what a diff decides, what a client is
 * configured with, and the methods that client offers.
 *
 * `AccessPolicySnapshot.raw` is the untrimmed policy body on purpose. A policy PUT replaces the
 * whole policy and Dibbler only owns the email includes, so the snapshot has to carry every other
 * field forward untouched — see model.ts's policyWriteBody, which is what turns `raw` into a body.
 *
 * `AccessSyncPlan.manageable` is false for anything that is not a plain email allowlist. That is a
 * report, not an error: an `email_domain` or group include means adding or removing an address
 * changes nothing at the edge, and the caller says so rather than claiming a sync.
 *
 * @api-declaration
 * AccessPolicySnapshot — { policyId, name, rules, raw } as read from Cloudflare
 * AccessSyncPlan — { manageable, reason, add, remove, unchanged, emails }
 * AccessRuleKind, AccessRule — one `include` entry, classified
 * CloudflareAccessConfig — { accountId, appId, policyId, token }
 * CloudflareAccessClient — readPolicy() / writeEmails(emails, snapshot)
 *
 * @contract
 *   assertions:
 *     purity:          pure (type declarations only)
 *     state_ownership: []
 *     external_io:     []
 */

/** One entry of a policy's `include` array, classified. `other` covers group/Google/country/etc —
 *  anything whose presence means the policy is not a plain email allowlist. */
export type AccessRuleKind = 'email' | 'email_domain' | 'other';

export interface AccessRule {
  kind: AccessRuleKind;
  /** The address for an email rule, the domain for an email_domain rule, else a short label. */
  value: string;
}

export interface AccessPolicySnapshot {
  policyId: string;
  name: string;
  rules: AccessRule[];
  /** The untouched policy body, so writeEmails can PUT it back with only `include` replaced. */
  raw: Record<string, unknown>;
}

export interface AccessSyncPlan {
  /** False when the policy contains anything other than explicit email rules. */
  manageable: boolean;
  /** Human-readable reason when not manageable, else ''. */
  reason: string;
  add: string[];
  remove: string[];
  unchanged: string[];
  /** The full desired set, normalised (lowercased, deduped, sorted). */
  emails: string[];
}

export interface CloudflareAccessConfig {
  accountId: string;
  appId: string;
  policyId: string;
  token: string;
}

export interface CloudflareAccessClient {
  readPolicy(): Promise<AccessPolicySnapshot>;
  /** Replaces the policy's email includes with exactly `emails`, preserving every other field.
   *  Throws on a non-2xx so the caller never reports a sync that did not happen. */
  writeEmails(emails: string[], snapshot: AccessPolicySnapshot): Promise<AccessPolicySnapshot>;
}

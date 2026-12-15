/**
 * @file orchestrator/src/util/entityIdentity.ts
 * @stamp 2026-11-05
 * @architectural-role Pure Function — deterministic normalisation and parsing for entity identity
 * @description
 * The v0 resolution rules, in one place: emails are trimmed and lowercased; merchant names are
 * trimmed, lowercased and internal whitespace collapsed. Nothing here guesses, fuzzy-matches, or
 * asks a model what something means (docs/principles.md §3, §2). A source row either yields an
 * exact alias key or it does not, and the projector only ever resolves on those keys.
 *
 * parseSender handles the two shapes email_classifications actually stores: a bare address, and
 * the common `Display Name <address>` form. It deliberately does not attempt RFC 5322 parsing; a
 * sender it cannot read simply produces no person entity (the event is still projected).
 *
 * @api-declaration
 * normalizeEmail(value) — trimmed/lowercased address, or null when there is no usable @-address
 * normalizeMerchantName(value) — trimmed/lowercased/whitespace-collapsed merchant key, or null
 * normalizeEntityAlias(kind, value) — the lookup key for one of the three alias kinds, or null
 * isAutomatedSender(email) — whether an address is a role account rather than a correspondent
 * parseSender(value) — { email, displayName } from a stored sender string, or null
 * canonicalPersonName(displayName, email) — display name when present, otherwise the address
 * canonicalMerchantName(value) — trimmed merchant name, or the explicit "Unknown merchant" label
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export interface ParsedSender {
  email: string;
  displayName: string | null;
}

export function normalizeEmail(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/^mailto:/i, '').toLowerCase();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (!/^[^@<>]+@[^@<>]+\.[^@<>]+$/.test(trimmed)) return null;
  return trimmed;
}

export function normalizeMerchantName(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const normalised = value.trim().toLowerCase().replace(/\s+/g, ' ');
  return normalised || null;
}

/** The three alias keys the spine resolves on. `name` exists for a party with no address and no
 *  trading name — the plumber, Nan — so a member-made grouping has something exact to hang on. */
export type AliasKind = 'email' | 'merchant_name' | 'name';

export const ALIAS_KINDS: readonly AliasKind[] = ['email', 'merchant_name', 'name'];

export function isAliasKind(value: unknown): value is AliasKind {
  return value === 'email' || value === 'merchant_name' || value === 'name';
}

/**
 * The one place an alias value becomes a lookup key. Each kind has its own rule and they are not
 * interchangeable: an email that is not a usable address yields null (so a caller skips the row
 * rather than creating an entity keyed on garbage), while a name and a merchant string differ only
 * in what they mean. Both are lowercased and whitespace-collapsed because a member typing
 * "The  Plumber" and a source emitting "the plumber" must reach the same entity.
 */
export function normalizeEntityAlias(kind: AliasKind, value: string | null | undefined): string | null {
  if (kind === 'email') return normalizeEmail(value);
  return normalizeMerchantName(value);
}

export function parseSender(value: string | null | undefined): ParsedSender | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const raw = value.trim();

  const bracketed = /^(.*?)<([^<>]+)>\s*$/.exec(raw);
  if (bracketed) {
    const email = normalizeEmail(bracketed[2]);
    if (!email) return null;
    const displayName = bracketed[1].trim().replace(/^["']|["']$/g, '').trim();
    return { email, displayName: displayName || null };
  }

  const email = normalizeEmail(raw);
  return email ? { email, displayName: null } : null;
}

export function canonicalPersonName(displayName: string | null, email: string): string {
  const display = displayName?.trim();
  return display || email;
}

export function canonicalMerchantName(value: string | null | undefined): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || 'Unknown merchant';
}

/**
 * Whether an address belongs to a machine rather than a person.
 *
 * A person entity is the default because mail is usually written by someone. The exception is the
 * address itself saying it is not: a local part of `noreply`, `donotreply`, `billing`, `news`,
 * `hello` and similar is a role account, not a correspondent, and the entity it earns should be an
 * organisation — the same way the purchases source already treats a shop. That distinction matters
 * downstream, not here: an entity page branches on `kind`, so "Cloudflare" gets spend and a service
 * history rather than a last-contact date it can never have.
 *
 * Deliberately a local-part rule and nothing else. Display names lie (`"The Google Workspace Team"`),
 * and guessing from a domain would start classifying real people at gmail.com. A `+suffix` tag and
 * surrounding case are stripped first, since `NoReply+123@…` is the same robot.
 *
 * This is a heuristic about an address, not a judgement about a person: a false negative just means
 * a robot keeps a `person` page, which is the status quo before this existed.
 */
const AUTOMATED_LOCAL_PARTS = new Set([
  'noreply',
  'no-reply',
  'no_reply',
  'donotreply',
  'do-not-reply',
  'do_not_reply',
  'donotrespond',
  'noresponse',
  'mailer',
  'mailer-daemon',
  'postmaster',
  'bounce',
  'bounces',
  'notifications',
  'notification',
  'notify',
  'alerts',
  'alert',
  'service',
  'services',
  'support',
  'helpdesk',
  'mail',
  'news',
  'newsletter',
  'updates',
  'update',
  'marketing',
  'promotions',
  'promo',
  'hello',
  'info',
  'orders',
  'order',
  'receipts',
  'billing',
  'accounts',
  'account',
  'payments',
  'sales',
  'enquiries',
  'enquiry',
  'reception',
  'admin',
  'administrator',
  'bookings',
  'booking',
  'appointments',
  'appointment',
  'discover',
  'transaction',
  'transactions',
  'auto-confirm',
  'autoconfirm',
  'statements',
  'invoices',
  'invoice',
  'invoicing',
  // Compound segments: order-update@, payments-update@, shipment-tracking@, store-news@.
  'shipment',
  'tracking',
  'delivery',
  'deliveries',
  'dispatch',
  'notifly',
  'notice',
  'notices',
  'announcements',
]);

/** A suffix is enough on its own: the prefix is a product or a brand, the tail is still the robot. */
const AUTOMATED_SUFFIXES = ['noreply', 'no-reply', 'no_reply', 'donotreply', 'do-not-reply'];

export function isAutomatedSender(email: string | null | undefined): boolean {
  const normalised = normalizeEmail(email);
  if (!normalised) return false;
  const local = normalised.slice(0, normalised.lastIndexOf('@'));

  // "invoice+statements@…" is one account, not two: a `+tag` is routing, not identity.
  const base = local.split('+')[0];
  if (AUTOMATED_LOCAL_PARTS.has(base)) return true;

  // Split the rest into words. "order-update", "payments-update", "shipment-tracking",
  // "store-news" and "aws-marketing-email-replies" are all the same shape — a role word dressed up
  // as a compound — and a whole-segment match catches them without loosening the rule for real
  // names ("andrew.f", "alice.smith").
  const segments = base.split(/[.\-_]+/).filter(Boolean);
  if (segments.some((segment) => AUTOMATED_LOCAL_PARTS.has(segment))) return true;

  // Brand-prefixed robot accounts: google-noreply, firebase-noreply, cloudplatform-noreply,
  // pages-no-reply. The prefix is the product name, the suffix is still the robot.
  return (
    AUTOMATED_SUFFIXES.some((suffix) => base.endsWith(suffix)) ||
    local.startsWith('notification') ||
    local.startsWith('account') ||
    local.startsWith('admin')
  );
}

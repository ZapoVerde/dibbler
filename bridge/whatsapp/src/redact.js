/**
 * @file bridge/whatsapp/src/redact.js
 * @stamp 2026-10-28
 * @architectural-role Pure Function — credential-shaped text redaction
 * @description
 * WhatsApp is where one-time codes arrive, and an archive turns "a message I saw once" into "a
 * value anyone with the database or a backup can search forever". This is a deliberately narrow
 * first pass: only digits that sit within a short distance of an OTP-shaped keyword, because
 * blanket redaction of every 4–8 digit number would destroy prices, times and addresses, which are
 * most of the reason to keep the archive at all.
 *
 * The original is not retained anywhere on the bridge, and ingest gets the redacted string only.
 * Card numbers and passwords are not detected here; treat those as a known gap rather than a
 * guarantee (documented in bridge/whatsapp/README.md).
 *
 * @api-declaration
 * redactCredentials(text) — text with OTP-shaped digit runs replaced
 */

const OTP_SHAPED =
  /\b((?:otp|one[- ]time (?:code|pin)|verification code|security code|passcode|login code|code)\b[^\d\n]{0,24})(\d{4,8})\b/gi;

export function redactCredentials(text) {
  if (typeof text !== 'string' || text === '') return text;
  return text.replace(OTP_SHAPED, (_match, prefix) => `${prefix}[redacted]`);
}

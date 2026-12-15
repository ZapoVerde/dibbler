/**
 * @file frontend/src/components/settings/timezone.ts
 * @stamp 2026-10-28
 * @architectural-role Pure Function — browser/timezone helpers for the deployment Settings view
 * @description
 * A real IANA dropdown beats a freeform input that is easy to typo, and the browser already knows
 * both the current zone and how to label each entry with its UTC offset. Every helper degrades to
 * a usable answer rather than throwing when the browser lacks the API.
 *
 * @api-declaration
 * listTimezoneOptions() — every IANA zone the browser knows, or [] if unsupported.
 * browserTimezone() — the device's current zone, or ''.
 * formatUtcOffset(timezone) — "UTC+10" / "UTC-05:00" for a zone, or ''.
 *
 * @contract
 *   assertions:
 *     purity:          pure (reads browser Intl only)
 *     state_ownership: []
 *     external_io:     []
 */

export function listTimezoneOptions(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return [];
  }
}

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return '';
  }
}

export function formatUtcOffset(timezone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'shortOffset' }).formatToParts(
      new Date(),
    );
    const offset = parts.find((p) => p.type === 'timeZoneName')?.value ?? '';
    return offset.replace('GMT', 'UTC');
  } catch {
    return '';
  }
}

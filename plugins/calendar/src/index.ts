/**
 * @file plugins/calendar/src/index.ts
 * @stamp 2026-07-25
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * The contract orchestrator/pluginLoader.ts expects (same as lists/recipes/notes): an `info`
 * object, an async `registerTools`, and an optional `startBackgroundJobs`. get_calendar_schedule
 * closes over deps.settings to resolve workspace_timezone live on every call
 * (getCalendarScheduleTool.ts) — everything else is ctx.db/ctx.userId, supplied per-call.
 *
 * ICS feed URLs are secrets (docs/principles.md §12: a capability URL grants access on its
 * own, same as an API key) — resolved via deps.credentials ('cozi_ics_url'/'outlook_ics_url',
 * db/migrations/0014_calendar_ics_credentials.sql), same encrypted write-only store index.ts uses
 * for the LLM/Notion keys, editable from the Settings tab rather than a .env round-trip. The
 * owning user id and the masking flag are NOT secrets — neither grants access on its own — but
 * per docs/principles.md §13 they're still DB-backed (orchestrator_settings via deps.settings,
 * db/migrations/0015_settings_owner_ids.sql), Settings-tab-editable, plaintext, not .env-only:
 * only the legacy DIBBLER_CALENDAR_OWNER_USER_ID/DIBBLER_MASK_WORK_CALENDAR env vars remain, as
 * the fallback when the DB has no value yet.
 *
 * Google Calendar (docs/spec.md §6.7) is a separate, OAuth-based connection, not an ICS feed, and
 * it is per member (0099). The deployment keeps only the OAuth *client* id/secret
 * ('google_calendar_client_id' in settings, 'google_calendar_client_secret' in
 * provider_credentials); each member's refresh token is in user_credentials, and their calendar id
 * and sync cursor are in user_integration_settings. Tools resolve the caller's client through
 * deps.userIntegrations, and the poll loop iterates connected members — there is no household
 * calendar connection to resolve.
 *
 * Best-effort like Notion sync: any feed/connection that fails to resolve (unset, or explicitly
 * unmanaged) is simply skipped — ICS sync and Google sync are independent and either, both, or
 * neither can be configured; native events via create/update/delete_calendar_event always work
 * regardless.
 *
 * @api-declaration
 * info — plugin identity
 * registerTools(deps) — returns [get_calendar_schedule, create_calendar_event,
 *   update_calendar_event, delete_calendar_event]
 * startBackgroundJobs(deps) — starts both poll loops and returns one stop function. Neither loop
 *   captures its config at boot: the ICS tick resolves the owner, mask and feed URLs, and the
 *   Google tick resolves each member's connection, so a Settings save applies on the next pass.
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs tools that do IO; resolves credentials/settings; starts
 *                      background poll timers)
 *     state_ownership: [the ICS sync poll timer and the Google sync poll timer]
 *     external_io:     [Postgres, via deps.credentials/deps.settings, inside each poll tick]
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { log } from '@dibbler/orchestrator/logger';
import { createGetCalendarScheduleTool } from './getCalendarScheduleTool.js';
import { createCreateCalendarEventTool } from './createCalendarEventTool.js';
import { createUpdateCalendarEventTool } from './updateCalendarEventTool.js';
import { createDeleteCalendarEventTool } from './deleteCalendarEventTool.js';
import { startIcsSyncLoop, type IcsFeedConfig, type IcsSyncConfig } from './icsSync.js';
import { syncGoogleOnce } from './googleSync.js';

const ICS_POLL_INTERVAL_MS = 30 * 60_000; // ICS feeds publish on their own schedule; unlike Notion's ~30s reconcile, near-real-time isn't needed
const GOOGLE_POLL_INTERVAL_MS = 5 * 60_000; // closer to real bidirectional than ICS, without needing Google's push-channel webhooks

export const info = {
  id: 'calendar',
  name: 'Calendar',
  description: 'Workspace calendar: read-only Cozi/Outlook feeds and bidirectional Google Calendar sync, aggregated with native Dibbler events.',
  config: [
    {
      key: 'cozi_ics_url',
      kind: 'secret',
      scope: 'household',
      label: 'Cozi ICS feed URL',
      help: 'Cozi → Settings → Share calendar → copy the iCal link. Read-only.',
    },
    {
      key: 'outlook_ics_url',
      kind: 'secret',
      scope: 'household',
      label: 'Outlook ICS feed URL',
      help: 'Outlook → Calendar → Share → publish, then paste the ICS link. Read-only.',
    },
    {
      key: 'google_calendar_client_id',
      kind: 'text',
      scope: 'household',
      label: 'Google OAuth client id',
      help: 'One per deployment, from Google Cloud Console → Credentials. Shared with Gmail, so Email needs it too.',
    },
    {
      key: 'google_calendar_client_secret',
      kind: 'secret',
      scope: 'household',
      label: 'Google OAuth client secret',
      help: 'The matching secret for the client id above. Core reads it for every member\'s Gmail and Calendar grant, so it outlives this package.',
    },
    {
      key: 'google_calendar_owner_user_id',
      kind: 'text',
      scope: 'household',
      label: 'Legacy Google calendar owner',
      help: 'Superseded by the per-member connection. Only read by the old household-level sync.',
    },
    {
      key: 'calendar_owner_user_id',
      kind: 'text',
      scope: 'household',
      label: 'Calendar owner',
      help: 'Which member\'s calendar the deployment view treats as its own.',
    },
    {
      key: 'mask_work_calendar',
      kind: 'toggle',
      scope: 'household',
      label: 'Hide work event details',
      help: 'Shows work events as busy blocks rather than titles.',
      default: false,
    },
    {
      key: 'google_calendar_refresh_token',
      kind: 'secret',
      scope: 'member',
      label: 'Google Calendar',
      help: 'Connects your own calendar. Each member connects their own account.',
      write: 'custom',
    },
    {
      key: 'google_calendar_id',
      kind: 'internal',
      scope: 'member',
    },
    {
      key: 'google_calendar_sync_token',
      kind: 'internal',
      scope: 'member',
    },
  ],
  version: '1.0.0',
  // The PluginInfo contract this package was written against. The loader refuses a package
  // whose declared apiVersion the host does not implement, with a message naming the field.
  apiVersion: '1',
};

export async function registerTools(deps: PluginDeps): Promise<RegisteredTool[]> {
  // Per caller: the tool resolves the invoking member's own Google connection, never a shared one.
  const googleForUser = (userId: string) => deps.userIntegrations.googleCalendar(userId);
  return [
    createGetCalendarScheduleTool(deps.settings),
    createCreateCalendarEventTool(googleForUser),
    createUpdateCalendarEventTool(googleForUser),
    createDeleteCalendarEventTool(googleForUser),
  ];
}

export async function startBackgroundJobs(deps: PluginDeps): Promise<() => void> {
  /** Resolved on every tick, not once here: the owner, mask and feed URLs are all Settings values,
   *  and a save must apply without reloading the package or the process. */
  async function resolveIcsConfig(): Promise<IcsSyncConfig | undefined> {
    const ownerUserId =
      (await deps.settings.get('calendar_owner_user_id')) ?? process.env.DIBBLER_CALENDAR_OWNER_USER_ID;
    if (!ownerUserId) return undefined;

    const [coziUrl, outlookUrl, maskSetting] = await Promise.all([
      deps.secrets.resolve('cozi_ics_url', process.env.DIBBLER_COZI_ICS_URL),
      deps.secrets.resolve('outlook_ics_url', process.env.DIBBLER_OUTLOOK_ICS_URL),
      deps.settings.get('mask_work_calendar'),
    ]);

    const feeds: IcsFeedConfig[] = [];
    if (coziUrl) feeds.push({ source: 'cozi', url: coziUrl });
    if (outlookUrl) feeds.push({ source: 'outlook', url: outlookUrl });
    if (feeds.length === 0) return undefined;

    return {
      ownerUserId,
      feeds,
      maskWorkCalendar: (maskSetting ?? process.env.DIBBLER_MASK_WORK_CALENDAR) === 'true',
    };
  }

  // Started even while unconfigured: the loop's tick is a no-op until Settings has an owner and at
  // least one feed, and starting it unconditionally is what lets a later save begin syncing without
  // a reload. The old boot-time "disabled" log is kept as orientation, not as a state machine.
  const icsTimer = startIcsSyncLoop(deps.db, resolveIcsConfig, ICS_POLL_INTERVAL_MS);
  if (!(await deps.settings.get('calendar_owner_user_id')) && !process.env.DIBBLER_CALENDAR_OWNER_USER_ID) {
    log.info(
      'calendar: no owning user configured (Settings tab or DIBBLER_CALENDAR_OWNER_USER_ID) — ICS sync stays idle; native events via create/update/delete_calendar_event still work',
    );
  }

  const googleUsers = await deps.userCredentials.listUsersWith('google_calendar_refresh_token');
  if (googleUsers.length === 0) {
    // No early return: the tick re-reads the connected set, so a connection made after boot is
    // picked up on the next poll without a restart.
    log.info('calendar: no member has connected Google Calendar yet — the sync loop will pick one up when they do');
  }

  async function tickGoogle(): Promise<void> {
    // Every connected member, each through their own token, their own calendar id and their own
    // sync cursor. One member's grant is never used for another's events.
    const users = await deps.userCredentials.listUsersWith('google_calendar_refresh_token');
    for (const userId of users) {
      const client = await deps.userIntegrations.googleCalendar(userId);
      if (!client) continue;
      try {
        await syncGoogleOnce(deps.db, client, userId, deps.userIntegrationSettings);
      } catch (err) {
        log.error(`google calendar sync failed for ${userId}`, err);
      }
    }
  }

  void tickGoogle();
  const googleTimer = setInterval(() => void tickGoogle(), GOOGLE_POLL_INTERVAL_MS);
  googleTimer.unref();
  log.info('calendar: google sync every 5 minute(s) across connected members');

  return () => {
    clearInterval(icsTimer);
    clearInterval(googleTimer);
  };
}

/**
 * @file frontend/src/lib/saveDownload.ts
 * @stamp 2026-11-11
 * @architectural-role IO Wrapper — hands a stored IRC download to the browser's save dialog
 * @description
 * The one place that turns a download id into a file on the person's device. Three surfaces want
 * it — the Books Downloads panel, an IRC result card in chat, and the chat turn poller, which saves
 * a file the moment a tool reports fetching one — and none should re-implement the failure
 * handling.
 *
 * It lives in `lib/` rather than inside the Books package's `ui/` because the third caller is core: the
 * chat view reacts to `GET /v1/chat/status` reporting a new download, and a core module may not
 * import from a package's `ui/` (that is the direction the plugin-UI seam forbids — see
 * `lib/pluginViews.ts` and `scripts/verify-plugin-ui.mjs`). The helper's only dependency is
 * `api/clientIrc`, so `lib/` is where it belongs; the package imports it like any other seam.
 *
 * It cannot be a plain `<a href download>`: the API authenticates with a bearer header, not a
 * cookie, so a bare navigation would arrive unauthenticated and save an error page. The bytes are
 * fetched and handed to an object URL instead. That does cost memory equal to the file size, which
 * is the right trade for ebooks (tens of MB) and the reason this is not used for anything larger.
 *
 * A 410 is not a failure here: it means the row exists and the 30-day window took its file. The
 * caller is told `missing: true` so it can flip the row to expired and offer Retry, which is the
 * whole point of the row outliving the file.
 *
 * The object URL is revoked after ten seconds rather than immediately: revoking before the browser
 * has committed the save cancels it in some browsers, and a leaked URL for ten seconds is harmless.
 *
 * @api-declaration
 * saveIrcDownloadToDevice(id, apiKey) — fetch, trigger the save, resolve the outcome
 * SaveIrcFileOutcome — ok with a filename, expired (`missing`), or an error message
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP, DOM anchor click, object URL lifecycle)
 *     state_ownership: [the object URL this creates and revokes]
 *     external_io:     [GET /v1/irc-downloads/:id/file]
 */

import { downloadIrcFile } from '../api/clientIrc';

export type SaveIrcFileOutcome =
  | { ok: true; filename: string }
  | { ok: false; missing: true }
  | { ok: false; missing: false; error: string };

const REVOKE_DELAY_MS = 10_000;

export async function saveIrcDownloadToDevice(
  id: string,
  apiKey: string | null,
): Promise<SaveIrcFileOutcome> {
  const result = await downloadIrcFile(id, apiKey);
  if (!result.ok) {
    return result.missing
      ? { ok: false, missing: true }
      : { ok: false, missing: false, error: result.error };
  }

  const url = URL.createObjectURL(result.blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = result.filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);

  return { ok: true, filename: result.filename };
}

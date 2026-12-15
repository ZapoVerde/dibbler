/**
 * @file bridge/whatsapp/src/ingestClient.js
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — posts normalised messages to the orchestrator
 * @description
 * One HTTP call, one internal route. The bridge never touches Postgres and never sees a bearer key
 * per member: the orchestrator's `/v1/internal/whatsapp/ingest` takes the session's `user_id` and
 * runs the same `ingest_whatsapp_messages` tool, scoped to that user, that an external caller would
 * reach through `/v1/tools/:name`. The bridge is trusted first-party infrastructure and already
 * holds every member's session, so the shared token protects the route rather than trying to
 * pretend the bridge is an untrusted client.
 *
 * A non-2xx is thrown, never swallowed: the session requeues the batch, because a dropped batch is
 * silent data loss and WhatsApp expires the original.
 *
 * @api-declaration
 * createIngestClient({ baseUrl, token, logger }) — { send(userId, messages) }
 */

const INGEST_PATH = '/v1/internal/whatsapp/ingest';
const TIMEOUT_MS = 20_000;

export function createIngestClient({ baseUrl, token, logger }) {
  return {
    async send(userId, messages) {
      const response = await fetch(`${baseUrl}${INGEST_PATH}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ user_id: userId, messages }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      if (!response.ok) {
        const detail = (await response.text()).slice(0, 300);
        const error = new Error(`ingest returned ${response.status}: ${detail}`);
        // 4xx means this batch is malformed and will never succeed; requeueing it forever would
        // wedge the queue behind a permanent failure. 5xx/network is transient and is retried.
        error.status = response.status;
        throw error;
      }

      const body = await response.json();
      logger.debug(`ingest accepted ${body.stored ?? messages.length} message(s)`);
      return body;
    },
  };
}

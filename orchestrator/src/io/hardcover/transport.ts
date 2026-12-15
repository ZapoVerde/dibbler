/**
 * @file orchestrator/src/io/hardcover/transport.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — one GraphQL POST against api.hardcover.app
 * @description
 * The single request shape the catalogue client sends: POST a query and variables, map HTTP and
 * GraphQL failures onto messages a human can act on, and return the `data` envelope. Moved
 * verbatim out of createHardcoverClient, which used to close over these values.
 *
 * Every failure here names the remedy rather than the symptom: 401 means replace the key in
 * Settings → Credentials, 403 means the token lacks read:catalog, 429 names the free-tier quota.
 * The 20-second timeout is unconditional — a hanging catalogue request must not hold a tool call
 * open. Response bodies are truncated to 200 characters so an HTML error page cannot flood a log.
 *
 * @api-declaration
 * createHardcoverTransport({ token, endpoint?, fetchImpl? }) -> HardcoverTransport
 *   .graphql<T>(query, variables) -> Promise<T> — POST to the endpoint; throws a message that
 *     states the likely remedy on 401/403/429, a GraphQL error, or an empty data envelope
 * HardcoverTransport — the generic call signature the operation slices receive
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via the injected fetch)
 *     state_ownership: []
 *     external_io:     [api.hardcover.app]
 */

export const DEFAULT_ENDPOINT = 'https://api.hardcover.app/v1/graphql';

export interface GraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message?: string }>;
}

export interface HardcoverTransport {
  graphql<T>(query: string, variables: Record<string, unknown>): Promise<T>;
}

export function createHardcoverTransport(options: {
  token: string;
  endpoint?: string;
  fetchImpl?: typeof fetch;
}): HardcoverTransport {
  const endpoint = options.endpoint ?? DEFAULT_ENDPOINT;
  const fetchImpl = options.fetchImpl ?? fetch;

  async function graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // Hardcover requires the Bearer prefix; a bare token returns 400 invalid_request.
          authorization: `Bearer ${options.token}`,
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      throw new Error(
        `Hardcover request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      if (response.status === 401) {
        throw new Error('Hardcover rejected the token (401). Replace hardcover_api_key in Settings → Credentials.');
      }
      if (response.status === 403) {
        throw new Error(
          `Hardcover token lacks the required scope (403). It needs read:catalog. ${body.slice(0, 200)}`,
        );
      }
      if (response.status === 429) {
        throw new Error('Hardcover rate limit hit (429). The free tier is 5,000 requests/day.');
      }
      throw new Error(`Hardcover returned HTTP ${response.status}: ${body.slice(0, 200)}`);
    }

    const body = (await response.json()) as GraphQLResponse<T>;
    if (body.errors?.length) {
      throw new Error(`Hardcover GraphQL error: ${body.errors.map((e) => e.message ?? 'unknown').join('; ')}`);
    }
    if (!body.data) throw new Error('Hardcover returned no data');
    return body.data;
  }

  return { graphql };
}

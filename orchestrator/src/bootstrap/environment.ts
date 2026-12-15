/**
 * @file orchestrator/src/bootstrap/environment.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — process-wide network environment and required-env access
 * @description
 * The first startup phase. It applies the one process-wide socket default this container needs and
 * records the resolvers the process actually received, then exposes the tiny `requireEnv` helper
 * every later phase uses. Kept apart from the composition root because reading env and mutating a
 * Node-wide default is IO, while main() should only sequence phases.
 *
 * This file deliberately does not validate the shape of any phase's config. Each phase still owns
 * its own required values and its own failure message, at the same point it did before the split.
 *
 * @api-declaration
 * requireEnv(name) — the value of a required environment variable; throws `${name} is required`.
 * configureProcessEnvironment() — disables Happy Eyeballs process-wide and logs the DNS resolvers.
 *
 * @contract
 *   assertions:
 *     purity:          impure (mutates Node's process-wide socket defaults, reads env and /etc/resolv.conf, logs)
 *     state_ownership: []
 *     external_io:     [process env, /etc/resolv.conf, logger]
 */

import { setDefaultAutoSelectFamily } from 'node:net';
import { getServers } from 'node:dns';
import { readFileSync } from 'node:fs';
import { log } from '../io/logger.js';

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

/** What this process will actually resolve against: Node sees only the embedded `127.0.0.11`,
 *  so the real answer (Docker's own comment naming the upstream servers it forwards to — the
 *  compose-level `dns:` pin, when set) is read back out of /etc/resolv.conf alongside it. Logged
 *  once at boot so the pin is verifiable from the log, not assumed. Never throws — a missing or
 *  unreadable file just degrades to the nameservers. */
function describeDnsSetup(): string {
  const servers = getServers().join(', ');
  try {
    const upstream = readFileSync('/etc/resolv.conf', 'utf8')
      .split('\n')
      .filter((line) => line.includes('ExtServers') || line.includes('Overrides'))
      .map((line) => line.replace(/^#\s*/, '').trim())
      .join('; ');
    return upstream ? `${servers} (${upstream})` : servers;
  } catch {
    return servers;
  }
}

/**
 * This container has no functional IPv6 route (loopback only), but Node 20+ defaults to Happy
 * Eyeballs (autoSelectFamily) for any hostname that resolves both an A and AAAA record — racing
 * IPv4 against IPv6 rather than trying IPv4 first. Confirmed live: fetch() to
 * geocoding-api.open-meteo.com (which has an AAAA record) hung until timeout, while the exact same
 * origin over a raw IPv4 socket responded in ~200ms. Disabling it process-wide is safe here since
 * nothing in this deployment has real IPv6 connectivity to lose, and it protects every future
 * outbound call from the same failure mode.
 *
 * The resolver line proves which servers won (`docker logs dibbler-orchestrator | grep 'dns
 * resolvers'`) rather than assuming the compose pin worked.
 */
export function configureProcessEnvironment(): void {
  setDefaultAutoSelectFamily(false);
  log.info(`dns resolvers: ${describeDnsSetup()}`);
}

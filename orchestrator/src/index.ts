/**
 * @file orchestrator/src/index.ts
 * @stamp 2026-11-10
 * @architectural-role Orchestrator — process entry point / composition root
 * @description
 * Reads no config and constructs nothing itself: main() is now the explicit sequence of startup
 * phases under bootstrap/. Each phase owns one band of the old monolithic main(), and the order of
 * the calls is the behaviour the single function used to encode:
 *
 *   1. environment.ts      — Happy Eyeballs off, log resolvers, requireEnv helper
 *   2. persistence.ts      — app pool, optional agent pool, every store over the app connection
 *   3. modelRuntime.ts     — credential resolution, connection stores, one gated LLM, vision/images,
 *                            python probe, embeddings
 *   4. tooling.ts          — dynamic plugin load, core tools, one tool registry
 *   5. chatRuntime.ts      — API keys, WhatsApp bridge, chat stores, turn coordinator + boot sweep
 *   6. schedulers.ts       — background loops, in their original start/log order
 *   7. http.ts             — access identity, final env, startHttpServer (listen)
 *
 * Two details stay in this file because moving them would change behaviour: pluginsDir is resolved
 * from this module's own import.meta.url (../../plugins lands on /app/plugins from dist/index.js),
 * and the top-level main().catch() is the one place a failed phase is logged and turned into exit 1.
 * The Postgres pool precedes the LLM clients because their config may live in the database; nothing
 * else imports this file — it is wiring, not a reusable module.
 *
 * @api-declaration
 * (entry point — no exports)
 *
 * @contract
 *   assertions:
 *     purity:          impure (process startup; delegates env, Postgres pool and HTTP listener to phases)
 *     state_ownership: []
 *     external_io:     [indirect: Postgres and inbound HTTP through bootstrap/ phases]
 */

import { log } from './io/logger.js';
import { configureProcessEnvironment } from './bootstrap/environment.js';
import { createPersistence } from './bootstrap/persistence.js';
import { createModelRuntime } from './bootstrap/modelRuntime.js';
import { loadTooling } from './bootstrap/tooling.js';
import { createChatRuntime } from './bootstrap/chatRuntime.js';
import { startSchedulers } from './bootstrap/schedulers.js';
import { startHttpPhase } from './bootstrap/http.js';

async function main(): Promise<void> {
  configureProcessEnvironment();

  const persistence = await createPersistence();
  const models = await createModelRuntime(persistence);

  // Default matches the Docker image layout: /app/orchestrator/dist/index.js -> /app/plugins.
  // Computed here, not in bootstrap/tooling.ts, because moving the module moves the base URL.
  //
  // The second root is the drop-in directory (`docs/external-plugins.md`): a package checked out in
  // its own repo is symlinked into plugins-ext/, so one source serves dev, the dev server and the
  // image build. `…_DIRS` is the comma-separated form; the old single-dir variable still wins when
  // it is the only one set, so a deployment that pinned it is unaffected.
  const defaultPluginDirs = [
    new URL('../../plugins', import.meta.url).pathname,
    new URL('../../plugins-ext', import.meta.url).pathname,
  ];
  const pluginsDir =
    process.env.DIBBLER_PLUGINS_DIRS ?? process.env.DIBBLER_PLUGINS_DIR ?? defaultPluginDirs;
  const tooling = await loadTooling(persistence, models, pluginsDir);

  // Stop plugin timers deterministically on shutdown. They are unref'd, so the process would exit
  // without this — but a SIGTERM mid-tick that lets an interval fire once more after the pool has
  // begun closing is a confusing error in the log rather than a real failure. One signal handler,
  // here, because this is the once place that holds every stop function.
  const shutdown = (signal: string): void => {
    const jobs = tooling.runtime.current().jobs;
    if (jobs.size > 0) {
      log.info(`stopping ${jobs.size} plugin job(s) on ${signal}: ${[...jobs.keys()].join(', ')}`);
    }
    for (const stop of jobs.values()) {
      try {
        stop();
      } catch (err) {
        log.warn('a plugin stop function threw during shutdown (continuing)', err);
      }
    }
    process.exit(0);
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  const chat = await createChatRuntime(persistence, models, tooling);

  startSchedulers(persistence, models, tooling, chat);
  startHttpPhase(persistence, models, tooling, chat);
}

main().catch((err) => {
  log.error('orchestrator failed to start', err);
  process.exit(1);
});

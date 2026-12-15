// Proves the plugin surface has not moved: every tool a package registers, grouped by the domain
// its `info` declares, plus whether it is hidden from the model's manifest.
//
// Why this exists: the modularity work is a refactor under a stable contract. Each step — adding
// manifest fields, moving a package's jobs out of registerTools, promoting a package into core —
// must be a no-op at the tool registry, and "a no-op" has to be checkable rather than asserted in a
// commit message. The fixture is the baseline; this script is the diff.
//
// It also closes a real gap: createToolRegistry builds `new Map(tools.map(t => [name, t]))`, so a
// duplicated tool name silently last-wins depending on directory order. Today the only collision is
// `classify_section`, which is an internal forced-schema call name rather than a registered tool.
// That is luck. Grouping by domain makes a duplicate visible as the same name under two domains,
// which is a failure rather than a coin toss.
//
// The deps here are the minimum a package needs to reach registerTools, all fakes at the I/O
// boundary — no Postgres, no LLM, no network. startBackgroundJobs is false so real setInterval
// pollers (temporal, calendar) never start against a fake pool that cannot answer them.
//
// One limitation worth stating, because it shapes what a diff means. These fakes resolve every
// credential to undefined, which is what exercises the documented "no key, no tool" path: `web`
// and `notifications` therefore contribute zero tools here and the fixture records that. So the
// fixture pins *what this fixture observes*, not what a package is capable of with a real key
// configured. A change that makes `web` register unconditionally is a genuine diff and should fail
// this check — but a deployment with a Brave key has always had two more tools than this fixture
// shows, and that gap is by design.
//
// Run:
//   node orchestrator/scripts/verify-plugin-manifest.mjs            compare against the fixture
//   node orchestrator/scripts/verify-plugin-manifest.mjs --write    rewrite the fixture
//
// --write exists for the deliberate case: a step that is *meant* to change the surface (a package
// promoted into core, a package deleted). Rewriting the fixture is then the recorded decision, and
// the diff in review is the evidence.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadPlugins } from '../dist/orchestrator/pluginLoader.js';
import { createPostgresClient } from '../dist/io/postgres.js';

const FIXTURE_URL = new URL('./plugin-tool-fixture.json', import.meta.url);
// Both roots: a drop-in package registers tools like any other, and the fixture is the record of
// the whole surface (docs/external-plugins.md).
const pluginsDir = [
  new URL('../../plugins', import.meta.url).pathname,
  new URL('../../plugins-ext', import.meta.url).pathname,
];
const write = process.argv.includes('--write');

let failures = 0;
let checks = 0;

function assert(condition, message) {
  checks += 1;
  if (condition) {
    console.log(`ok: ${message}`);
  } else {
    failures += 1;
    console.error(`not ok: ${message}`);
  }
}

/** A pool that answers only the four registry inserts keyRegistry.ts issues at load. */
function createFakePool() {
  return {
    async connect() {
      return {
        async query(sql) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (/^insert into (setting_keys|credential_names|user_credential_names|user_integration_setting_keys)/.test(sql.trim())) {
            return { rows: [] };
          }
          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

/** The full PluginDeps shape, every member present and inert. Registration does IO; these fakes
 *  never touch a real boundary, so a package that resolves a credential simply gets undefined and
 *  takes its documented "no key, no tool" path. */
const deps = {
  llm: {
    complete: async () => ({ content: '', toolCalls: [] }),
    listModels: async () => [],
  },
  embeddings: {
    name: 'stub',
    dimension: 8,
    embed: async (texts) => texts.map(() => []),
  },
  cipher: {
    encrypt: (value) => value,
    decrypt: (value) => value,
  },
  db: createPostgresClient(createFakePool()),
  credentials: {
    list: async () => [],
    resolve: async () => undefined,
    set: async () => {},
  },
  settings: {
    get: async () => undefined,
    set: async () => {},
  },
  userCredentials: {
    resolve: async () => undefined,
    resolveWithMeta: async () => undefined,
    list: async () => [],
    listUsersWith: async () => [],
    set: async () => {},
    delete: async () => {},
  },
  userIntegrationSettings: {
    get: async () => undefined,
    set: async () => {},
    delete: async () => {},
    list: async () => [],
  },
  userIntegrations: {
    gmail: async () => undefined,
    googleCalendar: async () => undefined,
    notion: async () => undefined,
  },
};

const tools = await loadPlugins(pluginsDir, deps, { startBackgroundJobs: false });

// --- group by the domain the loader attached, which is the package's own info.id -------------
const byDomain = new Map();
const ownerOfName = new Map();
const duplicates = new Map();

for (const tool of tools) {
  const name = tool.definition?.name;
  if (typeof name !== 'string' || name === '') {
    assert(false, 'every registered tool has a definition.name');
    continue;
  }
  const domainId = tool.domain?.id;
  if (typeof domainId !== 'string' || domainId === '') {
    assert(false, `tool "${name}" carries a domain id (the loader attaches the package info)`);
    continue;
  }

  if (ownerOfName.has(name)) {
    const owners = duplicates.get(name) ?? [ownerOfName.get(name)];
    owners.push(domainId);
    duplicates.set(name, owners);
  } else {
    ownerOfName.set(name, domainId);
  }

  let entry = byDomain.get(domainId);
  if (!entry) {
    entry = { tools: [], hidden: [] };
    byDomain.set(domainId, entry);
  }
  entry.tools.push(name);
  if (tool.hidden) entry.hidden.push(name);
}

// --- a duplicate name is a failure, not a directory-order coin toss ---------------------------
for (const [name, owners] of [...duplicates].sort()) {
  assert(false, `tool name "${name}" is registered more than once (${owners.join(', ')}) — createToolRegistry keeps only the last`);
}

// --- stable, readable output ----------------------------------------------------------------
const snapshot = {};
for (const domainId of [...byDomain.keys()].sort()) {
  const entry = byDomain.get(domainId);
  snapshot[domainId] = {
    tools: [...new Set(entry.tools)].sort(),
    hidden: [...new Set(entry.hidden)].sort(),
  };
}
const serialised = `${JSON.stringify(snapshot, null, 2)}\n`;

/** True when a package with this id is installed in either root. A drop-in lives in its own repo and
 *  is present only on a machine that linked it, so its fixture rows are a statement about the
 *  deployment, not about this checkout. Same rule the loader applies at boot. */
function installed(domainId) {
  return pluginsDir.some((root) => existsSync(join(root, domainId, 'src', 'index.ts')));
}

if (write) {
  writeFileSync(FIXTURE_URL, serialised);
  const total = [...byDomain.values()].reduce((sum, e) => sum + e.tools.length, 0);
  console.log(`wrote ${FIXTURE_URL.pathname}: ${Object.keys(snapshot).length} domains, ${total} tool registrations`);
} else {
  const expected = JSON.parse(readFileSync(FIXTURE_URL, 'utf8'));

  // Per-domain comparison, so a failure names the package rather than just "the set differs".
  // A domain whose package is not installed here is skipped with its reason stated: the fixture
  // still records it, and a clone that never linked that checkout must not read as a regression.
  const expectedDomains = Object.keys(expected).sort();
  const actualDomains = Object.keys(snapshot).sort();
  const skipped = [];

  for (const domainId of expectedDomains) {
    const want = expected[domainId];
    const got = snapshot[domainId];
    if (!got) {
      if (!installed(domainId)) {
        skipped.push(domainId);
        continue;
      }
      assert(false, `domain "${domainId}" registered no tools (expected ${want.tools.length})`);
      continue;
    }
    const missing = want.tools.filter((name) => !got.tools.includes(name));
    const added = got.tools.filter((name) => !want.tools.includes(name));
    const hiddenLost = want.hidden.filter((name) => !got.hidden.includes(name));
    const hiddenGained = got.hidden.filter((name) => !want.hidden.includes(name));
    assert(
      missing.length === 0 && added.length === 0,
      `domain "${domainId}" registers exactly its ${want.tools.length} tool(s)` +
        (missing.length ? ` — missing: ${missing.join(', ')}` : '') +
        (added.length ? ` — unexpected: ${added.join(', ')}` : ''),
    );
    assert(
      hiddenLost.length === 0 && hiddenGained.length === 0,
      `domain "${domainId}" keeps its hidden set` +
        (hiddenLost.length ? ` — no longer hidden: ${hiddenLost.join(', ')}` : '') +
        (hiddenGained.length ? ` — newly hidden: ${hiddenGained.join(', ')}` : ''),
    );
  }

  for (const domainId of actualDomains) {
    assert(expectedDomains.includes(domainId), `domain "${domainId}" is in the fixture (it is new — run --write if intended)`);
  }

  const total = [...byDomain.values()].reduce((sum, e) => sum + e.tools.length, 0);
  const expectedTotal = Object.values(expected).reduce((sum, e) => sum + e.tools.length, 0);
  const skippedTotal = skipped.reduce((sum, domainId) => sum + expected[domainId].tools.length, 0);
  assert(
    total === expectedTotal - skippedTotal,
    `the whole surface holds ${expectedTotal - skippedTotal} registrations` +
      (skippedTotal ? ` (${expectedTotal} in the fixture, ${skippedTotal} from packages not installed here)` : '') +
      ` — got ${total}`,
  );

  console.log(
    `\n${checks - failures}/${checks} checks passed across ${actualDomains.length} domains, ${total} tool registrations`,
  );
  if (skipped.length > 0) {
    console.log(`skip: ${skipped.join(', ')} — installed in another checkout, not linked here`);
  }
  if (failures > 0) process.exitCode = 1;
}

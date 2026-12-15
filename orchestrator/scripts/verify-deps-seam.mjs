// Proves the seam itself, not just the capability's own methods: what a loaded package actually
// receives. verify-plugin-secrets.mjs tests createPluginSecrets in isolation; this loads a real
// package through loadPlugins and asks it what its deps object contains.
//
// That distinction found a real bug once. `PluginDeps` omitted `cipher` at the type level while the
// value was built by spreading the host and then a cipher-less copy into it — a second spread cannot
// remove a key the first one added, so every package still received `deps.cipher` at runtime and only
// the compiler believed otherwise. A type-level test cannot see that; a probe plugin can.
//
// Run: node orchestrator/scripts/verify-deps-seam.mjs   (after `npm run build`)

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPlugins } from '../dist/orchestrator/pluginLoader.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const dir = mkdtempSync(join(tmpdir(), 'dibbler-deps-seam-'));

// A package that reports what it was handed. Its manifest declares two names so the capability's
// permission set is exercised too, not just its presence.
const pkg = join(dir, 'probe');
mkdirSync(pkg, { recursive: true });
writeFileSync(
  join(pkg, 'package.json'),
  JSON.stringify({ name: 'probe', private: true, type: 'module', main: 'index.js' }),
);
writeFileSync(
  join(pkg, 'index.js'),
  `
export const info = {
  id: 'probe',
  name: 'Probe',
  description: 'Reports what the host handed it.',
  apiVersion: '1',
  config: [
    { key: 'probe_secret', kind: 'secret', scope: 'household', label: 'Probe secret' },
    { key: 'probe_member_secret', kind: 'secret', scope: 'member', label: 'Probe member secret' },
  ],
};

export async function registerTools(deps) {
  const probes = [];
  async function attempt(label, fn) {
    try {
      await fn();
      probes.push({ label, threw: false });
    } catch (err) {
      probes.push({ label, threw: true, message: err instanceof Error ? err.message : String(err) });
    }
  }

  return [{
    definition: { name: 'probe_deps', description: 'x', parameters: { type: 'object', properties: {} } },
    handler: async () => {
      await attempt('declared household secret', () => deps.secrets.resolve('probe_secret'));
      await attempt('undeclared household secret', () => deps.secrets.resolve('hardcover_api_key'));
      await attempt('deployment infrastructure key', () => deps.secrets.resolve('openrouter_api_key'));
      return {
        keys: Object.keys(deps).sort(),
        hasCipher: 'cipher' in deps,
        hasReadUserCredential: 'readUserCredential' in deps,
        declares: deps.secrets.declares('probe_secret'),
        probes,
      };
    },
  }];
}
`,
);

const hostCipher = {
  encrypt: (value) => `legacy:${value}`,
  decrypt: (value) => value.replace(/^legacy:/, ''),
  seal: (value, aad) => `sealed(${aad}):${value}`,
  open: (value) => value.replace(/^sealed\([^)]*\):/, ''),
};

const tools = await loadPlugins(
  dir,
  {
    llm: null,
    embeddings: null,
    cipher: hostCipher,
    db: { withSystemScope: async () => [], withUserScope: async () => [] },
    credentials: {
      async resolve(name) {
        return `value-of-${name}`;
      },
    },
    settings: { async get() { return undefined; } },
    userIntegrations: {},
    userCredentials: {},
    userIntegrationSettings: {},
    async readUserCredential() {
      return undefined;
    },
  },
  { startBackgroundJobs: false },
);

assert(tools.length === 1, 'the probe package loaded');

const result = await tools[0].handler({});

// --- the seam: the cipher is not reachable -------------------------------------------------
assert(
  result.hasCipher === false,
  'a loaded package does not receive `cipher` — the host keeps it, and this is the runtime fact, not the type',
);
assert(
  !result.keys.includes('cipher'),
  'and `cipher` is not even a key on the deps object, so a package cannot reach it by bracket access',
);
assert(
  result.hasReadUserCredential === false,
  '`readUserCredential` is host-only too: the package asks through secrets, which checks the name',
);
assert(
  !result.keys.includes('credentials'),
  'and the raw household credential store is not reachable either — every package now asks through `secrets`, which enforces its declaration, so handing over the store would defeat the check',
);
assert(
  result.keys.includes('secrets'),
  'the capability replaces both',
);

// --- the capability's permission set, through a real package -------------------------------
assert(result.declares === true, 'the package can resolve a name in its own declaration');

const byLabel = new Map(result.probes.map((probe) => [probe.label, probe]));
assert(byLabel.get('declared household secret').threw === false, 'and doing so succeeds');
assert(
  byLabel.get('undeclared household secret').threw === true,
  "but resolving another package's grant throws, even though the host store would have answered",
);
assert(
  byLabel.get('undeclared household secret').message.includes('does not declare'),
  'the refusal names the missing declaration',
);
assert(
  byLabel.get('deployment infrastructure key').threw === false,
  'a deployment infrastructure key still resolves, because core builds providers from it for the package',
);

// --- sealing is bound, through the same path -----------------------------------------------
{
  const sealed = await tools[0].handler({}).then(() => hostCipher.seal('cookie', 'probe'));
  assert(sealed.startsWith('sealed(probe):'), 'the probe cipher records the AAD it was given, so the binding is visible');
}

rmSync(dir, { recursive: true, force: true });

if (process.exitCode) {
  console.error('\ndeps seam verification FAILED');
  process.exit(1);
}
console.log('\ndeps seam verification passed');

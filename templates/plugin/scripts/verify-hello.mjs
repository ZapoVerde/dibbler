// Proves the scaffold through the real loader contract — `info` and `registerTools` — without a
// database, a fake pool or the HTTP server. Run after `npm run build` (`npm run verify` does both).
//
// The point of the first verify is to catch the two mistakes that make a plugin silently useless:
// an `info.id` that does not match its directory, and a tool that cannot answer its own simplest
// call. Grow it as the package grows; `docs/verification.md` is the house style.

import { info, registerTools } from '../dist/index.js';

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

assert(info.id === '__PLUGIN_ID__', 'info.id matches the package directory');
assert(info.apiVersion === '1', 'the package declares the host API version it was written against');
assert(info.checkbox === true, 'the package is opt-in, so a household can turn it off');

const tools = await registerTools({});
assert(tools.length === 1, 'registerTools returns exactly the scaffold tool');

const [hello] = tools;
assert(hello?.definition?.name === '__TOOL_NAME__', 'the tool is registered under its declared name');
assert(hello?.definition?.parameters?.required?.includes('name'), 'the tool schema requires its argument');

const result = await hello.handler({ name: '  world  ' }, {});
assert(result?.message === 'Hello, world — from the __PLUGIN_ID__ plugin.', 'the tool trims and greets by name');

if (process.exitCode) {
  console.error('\nscaffold verification FAILED');
  process.exit(1);
}
console.log('\nscaffold verification passed');

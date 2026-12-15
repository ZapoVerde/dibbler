#!/usr/bin/env node
// Scaffolds one add-on package from templates/plugin, so the first working tool is minutes away
// instead of a copied boilerplate sweep. It does not install dependencies — the template's only
// dependency is the workspace orchestrator, already linked at the repo root — but it does refresh
// package-lock.json so `npm ci` in the image sees the new workspace. If a package adds a
// dependency later, `npm install` is the normal step.
//
// Usage:
//   npm run new:plugin -- <id>
//   npm run new:plugin -- <id> --name "Friendly Name" --description "What it does"
//
// The id is the package directory and the `info.id` the loader matches against it; it is also the
// prefix for the default tool name. Keep it lowercase and hyphenated.

import { cpSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TEMPLATE = join(ROOT, 'templates', 'plugin');
const PLUGINS = join(ROOT, 'plugins');

function fail(message) {
  console.error(`new-plugin: ${message}`);
  process.exit(1);
}

function usage() {
  console.log(`Usage: npm run new:plugin -- <id> [--name "Friendly Name"] [--description "What it does"]

  <id>            lowercase letters, digits and hyphens; becomes plugins/<id>
  --name          display name in Settings (default: the id, title-cased)
  --description   model-facing description (default: a placeholder to replace)`);
}

const args = process.argv.slice(2);
if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
  usage();
  process.exit(args.length === 0 ? 1 : 0);
}

const id = args[0];
let name = '';
let description = '';
for (let index = 1; index < args.length; index += 1) {
  const flag = args[index];
  const value = args[index + 1];
  if (flag === '--name' && value) {
    name = value;
    index += 1;
  } else if (flag === '--description' && value) {
    description = value;
    index += 1;
  } else {
    fail(`unknown argument "${flag}" — run with --help`);
  }
}

if (!/^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(id)) {
  fail(`invalid id "${id}" — use lowercase letters, digits and hyphens, starting and ending with a letter or digit (max 40)`);
}
if (existsSync(join(PLUGINS, id))) {
  fail(`plugins/${id} already exists`);
}
if (!existsSync(join(TEMPLATE, 'package.json'))) {
  fail(`template missing at ${TEMPLATE}`);
}

const title = name.trim() || id.split('-').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
const summary = description.trim() || `A new Dibbler add-on (${id}). Replace this description with what the model should know it does.`;
const toolName = `${id.replace(/-/g, '_')}_hello`;
const destination = join(PLUGINS, id);

cpSync(TEMPLATE, destination, { recursive: true });

const replacements = {
  // The template's preambles name their real path so the repo-wide preamble check passes on the
  // template too; the scaffold rewrites that path to the package's own.
  'templates/plugin/': `plugins/${id}/`,
  __PLUGIN_ID__: id,
  __PLUGIN_NAME__: title,
  __PLUGIN_DESCRIPTION__: summary,
  __TOOL_NAME__: toolName,
};

function replaceInFile(path) {
  const text = readFileSync(path, 'utf8');
  let next = text;
  for (const [token, value] of Object.entries(replacements)) {
    next = next.split(token).join(value);
  }
  if (next !== text) writeFileSync(path, next);
}

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      walk(path);
    } else if (/\.(json|ts|tsx|mjs|css|html|md)$/.test(entry)) {
      replaceInFile(path);
    }
  }
}

walk(destination);

// `npm ci` in the Dockerfile reads the lockfile before the source tree is copied, so a new
// workspace has to be recorded there; and its package.json has to be present before that install.
// The image build itself is generic (`npm run build`), so no build line is needed.
const dockerfilePath = join(ROOT, 'Dockerfile');
let dockerfileChanged = false;
if (existsSync(dockerfilePath)) {
  const dockerfile = readFileSync(dockerfilePath, 'utf8');
  const copyLine = `COPY plugins/${id}/package.json plugins/${id}/package.json`;
  if (!dockerfile.includes(copyLine)) {
    const marker = 'COPY frontend/package.json frontend/package.json';
    if (dockerfile.includes(marker)) {
      writeFileSync(dockerfilePath, dockerfile.replace(marker, `${copyLine}\n${marker}`));
      dockerfileChanged = true;
    } else {
      console.warn(`warning: could not find the Dockerfile marker — add this line before "RUN npm ci":`);
      console.warn(`  ${copyLine}`);
    }
  }
}

const lockUpdate = spawnSync(
  'npm',
  ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'],
  { cwd: ROOT, encoding: 'utf8' },
);
if (lockUpdate.status !== 0) {
  console.warn('warning: could not update package-lock.json; run `npm install` before deploying');
  if (lockUpdate.stderr) console.warn(lockUpdate.stderr.trim().split('\n').slice(-3).join('\n'));
}

console.log(`created plugins/${id}  (${title})`);
console.log(`  tool:      ${toolName}`);
console.log(`  verify:    npm run verify --workspace=@dibbler/plugin-${id}`);
if (dockerfileChanged) console.log('  wiring:    added the Dockerfile package.json copy');
if (lockUpdate.status === 0) console.log('  wiring:    recorded the workspace in package-lock.json');
console.log('');
console.log('next:');
console.log(`  npm run watch -- ${id}`);
console.log(`  npx tsc -p plugins/${id} && node plugins/${id}/scripts/verify-hello.mjs`);
console.log('');
console.log('The package is opt-in: enable it in Settings → Extensions after the next deploy.');
console.log('To add a tab, ship ui/ and add the view registry line — see docs/development.md.');

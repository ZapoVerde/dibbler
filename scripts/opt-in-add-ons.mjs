#!/usr/bin/env node
// One-off: opt the add-on packages into the manifest so Settings has something real to list.
// Not a general tool — it exists so the edit is reviewable as a script rather than 11 hand edits
// that could differ from each other.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;

/** id → the surfaces it contributes. Kept minimal and true: counts live in the registry, this is
 *  only the claim about which surfaces exist at all. */
const ADD_ONS = {
  books: { surfaces: { tools: true } },
  email: { surfaces: { tools: true, jobs: { disposable: false } } },
  github: { surfaces: { tools: true } },
  library: { surfaces: { tools: true } },
  notifications: { surfaces: { tools: true } },
  quotes: { surfaces: { tools: true, views: [{ type: 'habits', sections: ['urge', 'quotes'] }] } },
  recipes: { surfaces: { tools: true } },
  'shopping-analytics': { surfaces: { tools: true } },
  weather: { surfaces: { tools: true } },
  web: { surfaces: { tools: true } },
  whatsapp: { surfaces: { tools: true } },
};

const DIRS = {
  books: 'books',
  email: 'email',
  github: 'github',
  library: 'irc',
  notifications: 'notifications',
  quotes: 'quotes',
  recipes: 'recipes',
  'shopping-analytics': 'shopping-analytics',
  weather: 'weather',
  web: 'web',
  whatsapp: 'whatsapp',
};

function serializeSurfaces(surfaces) {
  const parts = [];
  if (surfaces.tools !== undefined) parts.push(`tools: ${surfaces.tools}`);
  if (surfaces.jobs !== undefined) parts.push(`jobs: { disposable: ${surfaces.jobs.disposable} }`);
  if (surfaces.routeFamilies !== undefined) {
    parts.push(`routeFamilies: [${surfaces.routeFamilies.map((r) => `'${r}'`).join(', ')}]`);
  }
  if (surfaces.views !== undefined) {
    const views = surfaces.views.map((view) => {
      const sections = view.sections ? `, sections: [${view.sections.map((s) => `'${s}'`).join(', ')}]` : '';
      return `{ type: '${view.type}'${sections} }`;
    });
    parts.push(`views: [${views.join(', ')}]`);
  }
  return `{ ${parts.join(', ')} }`;
}

let changed = 0;

for (const [id, meta] of Object.entries(ADD_ONS)) {
  const file = join(root, 'plugins', DIRS[id], 'src', 'index.ts');
  const source = readFileSync(file, 'utf8');

  if (source.includes('checkbox:')) {
    console.log(`skip ${id}: already declares a checkbox`);
    continue;
  }

  // Insert after the `description` (or capabilitySummary) line of the info object. Anchor on the
  // object opening so a package with a multi-line description still lands in the right place.
  const infoStart = source.indexOf('export const info = {');
  if (infoStart < 0) throw new Error(`${id}: no info object`);
  const infoEnd = source.indexOf('\n};', infoStart);
  if (infoEnd < 0) throw new Error(`${id}: unterminated info object`);

  const block = [
    `  version: '1.0.0',`,
    `  // Opted into the Settings checkbox: a household may not want this at all, or may want the`,
    `  // capability without its outside account (docs/modularity.md §1). Default-off.`,
    `  checkbox: true,`,
    `  surfaces: ${serializeSurfaces(meta.surfaces)},`,
  ].join('\n');

  const patched = `${source.slice(0, infoEnd)}\n${block}${source.slice(infoEnd)}`;
  writeFileSync(file, patched);
  console.log(`patched ${id} (plugins/${DIRS[id]})`);
  changed += 1;
}

console.log(`\n${changed} package(s) opted in`);

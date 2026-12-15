// Proves the event spine's source seam: core's three sources, then whatever packages registered.
//
// Before this seam the projector imported four projectors directly, SEQTA's among them. That was
// fine until SEQTA became a package: a disabled School still had its `seqta_lessons` read by core,
// and purging the package would have left a core module pointing at a dropped table. The checks
// below are the properties that make the seam worth having rather than ceremony.
//
// Run: node orchestrator/scripts/verify-projection-sources.mjs   (after `npm run build`)

import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CORE_PROJECTION_SOURCES,
  composeProjectionSources,
} from '../dist/io/projectionSources.js';
import { packageDir as resolvePackageDir, skip } from './plugin-roots.mjs';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(REPO, rel), 'utf8');

/**
 * A package may be host-owned (`plugins/<id>`) or a drop-in checkout linked into `plugins-ext/<id>`
 * (docs/external-plugins.md). School and Email are the second kind now, so each source and its dist
 * are resolved through the link rather than assumed to be under `plugins/`. A checkout that is
 * absent on this machine is a skip, not a failure — the same rule the loader applies at boot.
 */
const packageDir = resolvePackageDir;

const seqta = packageDir('seqta');
const seqtaContactsSource = seqta && existsSync(join(seqta.dir, 'dist', 'projection', 'contacts.js'))
  ? (await import(pathToFileURL(join(seqta.dir, 'dist', 'projection', 'contacts.js')).href)).seqtaContactsSource
  : undefined;
if (!seqtaContactsSource) {
  console.log('skip: the School package is not linked here, so its source is absent from the composed list');
}

const email = packageDir('email');
const emailClassifiedEventsSource = email && existsSync(join(email.dir, 'dist', 'projection', 'emailEvents.js'))
  ? (await import(pathToFileURL(join(email.dir, 'dist', 'projection', 'emailEvents.js')).href)).emailClassifiedEventsSource
  : undefined;
if (!emailClassifiedEventsSource) {
  console.log('skip: the Email package is not linked here, so its source is absent from the composed list');
}

// --- 1. core's list is exactly what still lives in core ---------------------------------------
{
  const ids = CORE_PROJECTION_SOURCES.map((source) => source.id);
  assert(
    ids.join(',') === 'purchases,calendar',
    `core projects purchases and calendar only (got ${ids.join(',')})`,
  );
  assert(
    CORE_PROJECTION_SOURCES.every((source) => source.pluginId === null),
    'every core source declares pluginId null, so nothing claims to be a package it is not',
  );

  // `purchases` before `calendar` is behaviour: purchase provenance is deterministic only because
  // the sequence is fixed. Email used to be first here and is now a package source; see the note in
  // projectionSources.ts for why the reordering is safe.
  assert(
    ids.indexOf('purchases') < ids.indexOf('calendar'),
    'and in the order the pre-seam file ran them, which is what keeps provenance stable',
  );
}

// --- 2. composition puts core first, then packages --------------------------------------------
{
  // The package half is assembled the way the composition root does it: whatever packages this
  // checkout has, in a fixed order. School is a drop-in, so it is present only when linked.
  const packageSources = [
    seqtaContactsSource,
    emailClassifiedEventsSource,
  ].filter(Boolean);
  const composed = composeProjectionSources(packageSources);
  const expected = ['purchases', 'calendar', ...packageSources.map((source) => source.id)].join(',');
  assert(
    composed.map((source) => source.id).join(',') === expected,
    `package sources are appended after core's (got ${composed.map((source) => source.id).join(',')})`,
  );
  assert(
    composed.slice(2).every((source) => source.pluginId !== null),
    'and each carries the owning package id, so its absence is explainable',
  );
  if (emailClassifiedEventsSource) {
    assert(
      composed.find((source) => source.id === 'email_classifications').pluginId === 'email',
      'email classification is Email’s now, not core’s',
    );
  } else {
    skip('email', 'its source is not in the composed list');
  }
}

// --- 3. a package cannot shadow a core source -------------------------------------------------
{
  const shadow = { id: 'purchases', pluginId: 'rogue', run: async () => ({ entities: 0, aliases: 0, events: 0 }) };
  const reported = [];
  const composed = composeProjectionSources([shadow], (duplicate) => reported.push(duplicate.id));
  assert(
    composed.filter((source) => source.id === 'purchases').length === 1,
    'a package registering a core source id does not produce a second entry',
  );
  assert(
    composed.find((source) => source.id === 'purchases').pluginId === null,
    "and the entry that survives is core's",
  );
  assert(reported.join(',') === 'purchases', 'the shadowing attempt is reported rather than dropped silently');
}

// --- 4. no core module imports a package's projection source ----------------------------------
{
  const offenders = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (!/\.ts$/.test(entry.name)) continue;
      const source = readFileSync(path, 'utf8');
      if (/from\s+'[^']*plugins(?:-ext)?\/seqta[^']*'/.test(source)) {
        offenders.push(path.slice(REPO.length).replace(/\\/g, '/'));
      }
    }
  };
  walk(join(REPO, 'orchestrator/src'));
  assert(
    offenders.length === 0,
    offenders.length === 0
      ? 'no core module imports the School package — the spine reaches it only through registration'
      : `core modules still import the package: ${offenders.join(', ')}`,
  );
}

// --- 5. the SEQTA source guards its table rather than assuming it ---------------------------------
if (seqtaContactsSource) {
  const source = readFileSync(join(seqta.dir, 'src', 'projection', 'contacts.ts'), 'utf8');
  assert(
    source.includes('tableExists(session') && source.includes('seqta_lessons'),
    'the package source still checks its table exists, so an enabled package on a mid-deploy database degrades instead of failing the batch',
  );
  assert(
    /pluginId:\s*'seqta'/.test(source),
    'and declares its owning package, which is what makes a disabled School visible in the composed list',
  );
}

// --- 5b. Email's source is the one that used to be core, unguarded ---------------------------------
// The package is a drop-in now, so its source is read through the link. The two core-side facts are
// asserted whether or not it is linked: they are about core, not about the checkout.
{
  if (email) {
    const source = readFileSync(join(email.dir, 'src', 'projection', 'emailEvents.ts'), 'utf8');
    assert(
      /pluginId:\s*'email'/.test(source),
      'the email source declares its owning package, so a disabled Email is absent from the composed list',
    );
    assert(
      !/tableExists/.test(source),
      'and needs no to_regclass guard — an enabled package always has its own table (its migration runs at boot)',
    );
  } else {
    skip('email', "its source's declaration is not checked");
  }
  const core = read('orchestrator/src/io/projectionSources.ts');
  assert(
    !/eventProjectionSources\/email/.test(core),
    'core no longer imports the email projector at all',
  );
}

// --- 6. a package with a projection/ directory wires it up -----------------------------------
{
  const pluginsDir = join(REPO, 'plugins');
  const problems = [];
  const roots = [pluginsDir, join(REPO, 'plugins-ext')].filter((root) => existsSync(root));
  for (const root of roots) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      // A drop-in is reached through a symlink, so `isDirectory()` alone would miss it; `statSync`
      // follows it, which is the same detail `pluginRoots.ts` relies on.
      if (!statSync(join(root, entry.name)).isDirectory()) continue;
      const indexPath = join(root, entry.name, 'src', 'index.ts');
      if (!existsSync(indexPath)) continue;
      const source = readFileSync(indexPath, 'utf8');
      const registersProjection = /registerProjectionSources/.test(source);
      const hasProjectionDir = existsSync(join(root, entry.name, 'src', 'projection'));
      // The failure this catches: a source is written and exported but never registered, which leaves
      // it dead code that looks wired. The reverse (a hook returning nothing) is harmless.
      if (hasProjectionDir && !registersProjection) {
        problems.push(`${relative(REPO, join(root, entry.name))} has projection/ but no registerProjectionSources export`);
      }
    }
  }
  assert(
    problems.length === 0,
    problems.length === 0
      ? 'every package with a projection/ directory exports registerProjectionSources'
      : problems.join('; '),
  );
}

console.log(process.exitCode === 1 ? '\nprojection sources FAILED' : '\nprojection sources passed');

// Proves the plugin-UI seam: what a package's `ui/` may reach, and that the registry and the
// directories cannot drift apart.
//
// Why this is a static check rather than an import test: the plugin registry pulls in React
// components and CSS, so Node cannot load it the way verify-view-registry.mjs loads the pure menu
// module. The properties below are all about *which specifier appears in a file*, so reading the
// source is the direct way to assert them — and it is the only way to catch a package reaching into
// `components/`, which would drag core chrome into a package's module graph.
//
// Five rules, each a real failure mode:
//
//   1. **Packages import only the seams.** `ui/`, `api/client`, `api/types`, `lib/`, `hooks/`,
//      their own files, and npm packages. Anything else — `components/`, `views/`,
//      `orchestrator/`, or a `../../frontend/src/...` climb — is a package depending on core
//      internals that were never promised to it.
//   2. **`lib/` is the escape hatch, deliberately.** A type the shell and a package both need
//      (ViewTitleBarMeta) belongs in `lib/`, not in `components/`. Rule 1 is what forces that.
//   3. **Every `ui/` declares itself.** A package with UI ships `ui/registry.ts`, its `id` matches
//      the directory, the shell globs that exact path, and the registry names at least one view.
//      Without this, a package's UI is dead weight behind a glob that never matches.
//   4. **View types are unique.** Two packages claiming the same type would silently overwrite
//      each other in the merged lookup; the menu and the renderer would then disagree about which
//      package owns a row.
//   5. **The glob is the only door.** No core module imports `@plugins/*`. If one does, the
//      package tree has bypassed the build-time seam and can drift from what the registry renders.
//
// Run: node scripts/verify-plugin-ui.mjs   (from frontend/)

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';

const FRONTEND = new URL('..', import.meta.url).pathname;
const PLUGIN_ROOTS = [
  join(FRONTEND, '..', 'plugins'),
  join(FRONTEND, '..', 'plugins-ext'),
];

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const rel = (path) => relative(join(FRONTEND, '..'), path).replace(/\\/g, '/');

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(path);
  }
  return out;
}

const uiDirs = PLUGIN_ROOTS.flatMap((root) =>
  existsSync(root)
    ? readdirSync(root)
        .map((id) => ({ id, root, dir: join(root, id, 'ui') }))
        .filter((entry) => existsSync(entry.dir) && statSync(entry.dir).isDirectory())
    : [],
);

// A directory name must identify one package across both roots: the loader is first-wins, so a
// duplicate here would mean the second package is silently never loaded while its UI still ships.
{
  const seen = new Map();
  for (const { id, root } of uiDirs) {
    const previous = seen.get(id);
    if (previous) {
      console.error(`FAIL: package '${id}' appears in both ${rel(previous)} and ${rel(root)}`);
      process.exitCode = 1;
    } else {
      seen.set(id, root);
    }
  }
}

const uiFiles = uiDirs.flatMap(({ dir }) => walk(dir));
assert(uiFiles.length > 0, 'at least one package ships a ui/ directory, so the seam is actually exercised');

/** The `ui/` directory a file belongs to, so a relative import is judged against the package's own
 *  root rather than against its parent directory. */
function packageRootOf(file) {
  const entry = uiDirs.find(({ dir }) => file === dir || file.startsWith(dir + '/'));
  return entry?.dir;
}

// --- 1. what a package's UI may import ------------------------------------------------------
{
  // The allow-list is a prefix table rather than a regular expression so the reason is readable
  // beside each entry.
  const ALLOWED = [
    { prefix: '@dibbler/frontend/ui', why: 'the primitive components' },
    { prefix: '@dibbler/frontend/api/', why: 'its own HTTP client and the shared types' },
    { prefix: '@dibbler/frontend/lib/', why: 'pure modules and shared shapes' },
    { prefix: '@dibbler/frontend/hooks/', why: 'self-contained hooks (useAdminUnlock)' },
  ];

  // Anything that reaches into core's tree is a violation even if the path happens to resolve.
  const FORBIDDEN = [
    { pattern: /^@dibbler\/frontend\/components\//, why: 'core chrome is not handed to a package' },
    { pattern: /^@dibbler\/frontend\/views\//, why: 'a package does not compose other views' },
    { pattern: /^@dibbler\/frontend\/App/, why: 'the composition root is the app\'s' },
    { pattern: /^@dibbler\/orchestrator/, why: 'the server shape reaches a package through api/types only' },
    { pattern: /^@plugins\//, why: 'one package does not import another package' },
    { pattern: /^(\.\.\/){2,}frontend\/src/, why: 'climbing into the app tree bypasses the alias seam' },
    { pattern: /^(\.\.\/)+components\//, why: 'climbing into core chrome bypasses the alias seam' },
  ];

  const violations = [];
  for (const file of uiFiles) {
    const source = readFileSync(file, 'utf8');
    const packageRoot = packageRootOf(file);
    for (const match of source.matchAll(/from\s+'([^']+)'/g)) {
      const spec = match[1];
      // Relative imports are the package's own business, as long as they stay inside its ui/.
      if (spec.startsWith('.')) {
        const resolved = join(dirname(file), spec);
        if (!resolved.startsWith(packageRoot + '/')) {
          violations.push(`${rel(file)}: relative import escapes the package (${spec})`);
        }
        continue;
      }
      const forbidden = FORBIDDEN.find((rule) => rule.pattern.test(spec));
      if (forbidden) {
        violations.push(`${rel(file)}: imports ${spec} — ${forbidden.why}`);
        continue;
      }
      if (spec.startsWith('@dibbler/')) {
        const allowed = ALLOWED.some((rule) => spec === rule.prefix || spec.startsWith(rule.prefix));
        if (!allowed) violations.push(`${rel(file)}: imports ${spec}, which is not on the seam`);
      }
    }
  }

  assert(
    violations.length === 0,
    violations.length === 0
      ? `every package UI import stays on the seam (${uiFiles.length} files)`
      : `package UI imports outside the seam:\n  ${violations.join('\n  ')}`,
  );
}

// --- 2. the shape the shell hands a view is in lib/, not components/ ------------------------
{
  const meta = join(FRONTEND, 'src', 'lib', 'viewTitleBarMeta.ts');
  assert(existsSync(meta), 'ViewTitleBarMeta lives in lib/, where a package may import it');

  const bar = readFileSync(join(FRONTEND, 'src', 'components', 'ViewTitleBar.tsx'), 'utf8');
  assert(
    /from '\.\.\/lib\/viewTitleBarMeta'/.test(bar),
    'the title bar imports that shape rather than declaring a second copy',
  );

  // Only import specifiers count, not prose: a comment may legitimately *mention* a shape to explain
  // where it lives, and treating that as an import made this check fail on documentation.
  const namedImporters = uiFiles.filter((file) => {
    const source = readFileSync(file, 'utf8');
    return [...source.matchAll(/from\s+'([^']+)'/g)].some((match) =>
      /types?$/.test(match[1]) && /ViewTitleBarMeta/.test(source),
    );
  });
  assert(
    namedImporters.every((file) => /lib\/viewTitleBarMeta/.test(readFileSync(file, 'utf8'))),
    'a package that imports the title-bar shape imports it from lib/, not components/ViewTitleBar',
  );
  assert(
    uiFiles.every(
      (file) =>
        ![...readFileSync(file, 'utf8').matchAll(/from\s+'([^']+)'/g)].some((match) =>
          match[1].includes('components/ViewTitleBar'),
        ),
    ),
    'and no package imports components/ViewTitleBar at all',
  );
}

// --- 3 + 4. every ui/ declares itself, and view types are unique ---------------------------
{
  const registryPath = join(FRONTEND, 'src', 'lib', 'pluginViews.ts');
  const registry = readFileSync(registryPath, 'utf8');

  assert(
    registry.includes('plugins/*/ui/registry.ts') &&
      registry.includes('plugins-ext/*/ui/registry.ts'),
    'pluginViews.ts globs both plugins/*/ui/registry.ts and plugins-ext/*/ui/registry.ts',
  );
  assert(
    !/from '@plugins\//.test(registry),
    'the core registry has no static package imports, so the glob is the only source of entries',
  );

  const claimed = new Map();
  const claimedSections = new Map();
  for (const { id, root, dir } of uiDirs) {
    const file = join(dir, 'registry.ts');
    assert(existsSync(file), `${rel(dir)} ships registry.ts`);
    if (!existsSync(file)) continue;

    const source = readFileSync(file, 'utf8');
    assert(
      new RegExp(`id:\\s*'${id}'`).test(source),
      `${rel(dir)}/registry.ts declares id '${id}'`,
    );

    const views = source.match(/views:\s*\{([\s\S]*?)\}/);
    // A package may ship only an Extensions panel (no tab of its own) — Drive is the first. The
    // seam has always supported that (`pluginViews.ts` reads `panel` independently of `views`), but
    // this check used to reject it, which would have forced a dummy view just to pass.
    const hasPanel = /panel:\s*[A-Za-z_$]/.test(source);
    const hasSections = /sections:\s*\{/.test(source);
    assert(
      Boolean(views) || hasPanel || hasSections,
      `${rel(dir)}/registry.ts declares a view, a section or an Extensions panel`,
    );

    // A section is claimed by exactly one package: the view that composes them looks the key up in
    // one table, so a duplicate would silently shadow the other package's component.
    const sections = source.match(/sections:\s*\{([\s\S]*?)\}/);
    if (sections) {
      for (const match of sections[1].matchAll(/\b([a-zA-Z][a-zA-Z0-9_-]*)\s*:/g)) {
        const key = match[1];
        const owner = claimedSections.get(key);
        if (owner) {
          console.error(`FAIL: section '${key}' is claimed by both ${owner} and ${id}`);
          process.exitCode = 1;
        } else {
          claimedSections.set(key, id);
        }
      }
    }
    if (!views) continue;

    for (const match of views[1].matchAll(/\b([a-zA-Z][a-zA-Z0-9_-]*)\s*:/g)) {
      const type = match[1];
      const owner = claimed.get(type);
      if (owner) {
        console.error(`FAIL: view type '${type}' is claimed by both ${owner} and ${id}`);
        process.exitCode = 1;
      } else {
        claimed.set(type, id);
      }
    }
  }

  // A package that ships a manifest view but no registry entry would build and never render. The
  // server-side manifest is the menu's source, so the two halves are checked against each other.
  // A package that ships ui/ but no src/index.ts (a prebuilt drop-in artifact — the Dockerfile
  // builds those without a build script) has no manifest to compare, so it fails here by name
  // rather than crashing the whole script on an ENOENT just above the message.
  for (const { id, root, dir } of uiDirs) {
    const manifestPath = join(root, id, 'src', 'index.ts');
    assert(
      existsSync(manifestPath),
      `${rel(join(root, id))} ships ui/, so ${rel(manifestPath)} must exist: a view is declared on the manifest, and the menu is built from it`,
    );
    if (!existsSync(manifestPath)) continue;

    // A panel-only package has no menu view to declare, so the manifest/view cross-check does not
    // apply. A package that does render a view must still say so on its manifest.
    const registrySource = readFileSync(join(dir, 'registry.ts'), 'utf8');
    if (!/views:\s*\{/.test(registrySource)) continue;

    const manifest = readFileSync(manifestPath, 'utf8');
    assert(
      /views:\s*\[/.test(manifest),
      `${rel(join(root, id))} declares a view on its manifest, so the menu can offer what the registry renders`,
    );
  }
}

// --- 5. the glob is the only door ----------------------------------------------------------
{
  const coreSources = walk(join(FRONTEND, 'src'));
  const bypasses = coreSources.filter((file) => /from '@plugins\//.test(readFileSync(file, 'utf8')));
  assert(
    bypasses.length === 0,
    bypasses.length === 0
      ? 'no core module imports @plugins/, so the build-time glob is the only door'
      : `these modules bypass the plugin-UI seam: ${bypasses.map(rel).join(', ')}`,
  );
}

console.log(process.exitCode === 1 ? '\nplugin UI seam FAILED' : '\nplugin UI seam passed');

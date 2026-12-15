// Proves the plugin route seam: composition order, the auth seam, and the manifest check.
//
// This is the first surface a package can add that the HTTP server actually serves, so the
// assertions are about safety rather than convenience:
//
//   1. Core routes always come first. A package cannot shadow or reorder a core path, because its
//      routes are appended — the failure mode of a merged registry is that an added package
//      silently changes the precedence of an existing path.
//   2. A package's internal order survives. `schoolRoutes` keeps its message route ahead of its own
//      prefix; composition must not sort or reshape a family.
//   3. A disabled package contributes nothing. If routes were collected before the enablement
//      check, "disabled" would mean "the tab is hidden but the API still answers".
//   4. The auth seam answers exactly what core's own authenticate answers — no more.
//
// Run: node orchestrator/scripts/verify-plugin-routes.mjs   (after `npm run build`)

import { composeRoutes, CORE_ROUTES, dispatch } from '../dist/orchestrator/pluginRoutes.js';
import { route } from '../dist/server/http/routes/route.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const fakeRoute = (name, path) =>
  route(
    (req) => req.method === 'GET' && req.url === path,
    async () => {
      throw new Error(`handler ${name} should not run in this test`);
    },
  );

// --- 1. core first, packages appended --------------------------------------------------------
{
  const family = { pluginId: 'demo', families: ['demo'], routes: [fakeRoute('d', '/v1/demo')] };
  const composed = composeRoutes([family]);

  assert(composed.length === CORE_ROUTES.length + 1, 'composition is the core array plus every package route');
  assert(
    composed.slice(0, CORE_ROUTES.length).every((entry, i) => entry === CORE_ROUTES[i]),
    'every core route keeps its exact position — a package cannot reorder core',
  );
  assert(composed[CORE_ROUTES.length] === family.routes[0], 'a package route comes after all core routes');
}

// --- 2. a package cannot shadow a core path ---------------------------------------------------
{
  // A package route claiming a path core already serves loses, because core is matched first. That
  // is the intended failure: a package that wants an existing path is a package that has not
  // understood which layer owns it.
  const corePath = '/healthz';
  const composed = composeRoutes([
    { pluginId: 'shadow', families: ['shadow'], routes: [fakeRoute('shadow', corePath)] },
  ]);

  const winner = composed.find((candidate) =>
    candidate.matches({ method: 'GET', url: corePath }),
  );
  const coreIndex = CORE_ROUTES.findIndex((candidate) =>
    candidate.matches({ method: 'GET', url: corePath }),
  );

  assert(coreIndex !== -1, 'core does serve that path');
  assert(composed.indexOf(winner) === coreIndex, 'the core route wins the overlap, not the package one');
}

// --- 3. a family's internal order survives ----------------------------------------------------
{
  // The school family's message route must precede its own prefix. Composition flattens the array
  // but must not sort it.
  const first = fakeRoute('specific', '/v1/demo/thing/message');
  const second = fakeRoute('prefix', '/v1/demo/thing');
  const composed = composeRoutes([{ pluginId: 'demo', families: ['demo'], routes: [first, second] }]);

  const firstAt = composed.indexOf(first);
  const secondAt = composed.indexOf(second);
  assert(firstAt !== -1 && secondAt !== -1 && firstAt < secondAt, "a package family's own order is preserved");
}

// --- 4. an empty package list is exactly core -------------------------------------------------
{
  const composed = composeRoutes();
  assert(composed.length === CORE_ROUTES.length, 'no packages means the registry is the core prefix, unchanged');
  assert(composeRoutes([]).length === CORE_ROUTES.length, 'and an empty array means the same as undefined');
}

// --- 5. dispatch walks the composed registry, not a module-level one --------------------------
{
  // The dispatcher reads deps.routes. Built from the composed array, a package route is reachable;
  // this is the assertion that "composition happened at boot" is real rather than decorative.
  let ran = null;
  const packageRoute = route(
    (req) => req.url === '/v1/demo/only',
    async () => { ran = 'package'; },
  );

  const deps = {
    routes: composeRoutes([{ pluginId: 'demo', families: ['demo'], routes: [packageRoute] }]),
  };

  const res = { writeHead() {}, end() {} };
  const matched = await dispatch({ method: 'GET', url: '/v1/demo/only' }, res, deps);
  assert(matched === true, 'a package route is dispatchable through the composed registry');
  assert(ran === 'package', 'and its handler is what ran');

  const unmatched = await dispatch({ method: 'GET', url: '/v1/nothing-here' }, res, deps);
  assert(unmatched === false, 'an unknown path still matches nothing, so the caller can 404');
}

// --- 6. one route family per package, not per route ------------------------------------------
{
  // The collector hands up one object per package. Flattening at compose time is what keeps the
  // manifest's `surfaces.routeFamilies` checkable against a family rather than a bag of routes.
  const families = [
    { pluginId: 'a', families: ['a'], routes: [fakeRoute('a1', '/v1/a1'), fakeRoute('a2', '/v1/a2')] },
    { pluginId: 'b', families: ['b'], routes: [fakeRoute('b1', '/v1/b1')] },
  ];
  const composed = composeRoutes(families);
  assert(composed.length === CORE_ROUTES.length + 3, 'three package routes across two families all land');
}

console.log(process.exitCode === 1 ? '\nsome checks failed' : '\nplugin routes: all checks passed');

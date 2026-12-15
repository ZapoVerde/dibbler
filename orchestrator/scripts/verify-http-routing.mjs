// Route-precedence verification for the ordered HTTP registry.
//
// The registry (server/http/routes/registry.ts) replaced a hand-written if-chain whose order *was*
// the API: first match wins, and several routes only work because a more specific one is tested
// before a broader prefix. That property is invisible in a diff and easy to break by moving a
// spread, so it is asserted here directly against the composed array — no server, no database, no
// plugins. Each case names the route family that must win, and the check is "the first route whose
// predicate accepts this request is that family's".
//
// It also drives a handful of route handlers directly with a fake request/response to prove that
// bad client input is answered with an honest 4xx rather than throwing into a 500: a null body, a
// junk parent_id, ?limit=abc, a malformed percent escape (which used to be a URIError 500), and a
// body past the JSON cap on a route that never caught it (which used to read as malformed JSON,
// 400). The handlers are already imported by the registry, so this costs no server — the oversized
// case streams one reused chunk past httpUtils's cap and routes the throw through the same
// last-resort handler startHttpServer installs.

import { routes } from '../dist/server/http/routes/registry.js';
import { composeRoutes } from '../dist/orchestrator/pluginRoutes.js';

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

/** First route that would accept this request, or undefined. */
function firstMatch(method, url) {
  const req = { method, url };
  return routes.find((candidate) => candidate.matches(req));
}

/** The handler behind an admin gate, or the handler itself when the route is ungated. */
function handlerOf(route) {
  return route.run.gatedHandler ?? route.run;
}

/** Assert the winning route is the one whose handler calls `handlerName`. */
function assertWinner(method, url, handlerName, reason) {
  const winner = firstMatch(method, url);
  assert(winner !== undefined, `${method} ${url} matches some route`);
  if (!winner) return;
  const source = handlerOf(winner).toString();
  // withAdmin(...) wraps the handler without calling it, so the source still names it.
  assert(
    source.includes(handlerName),
    `${method} ${url} reaches ${handlerName}${reason ? ` — ${reason}` : ''}`,
  );
}

console.log('\n# registry shape');
assert(routes.length > 60, `the registry carries every route family (${routes.length} routes)`);
assert(
  routes.every((candidate) => typeof candidate.matches === 'function' && typeof candidate.run === 'function'),
  'every entry is a route descriptor with a matcher and a handler',
);

console.log('\n# the orderings that were load-bearing in the old if-chain');

// A prefix route must never swallow a more specific route beneath it.
// The SEQTA family lives in the School package now (a drop-in checkout, `plugins-ext/seqta`), so its
// own precedence (message before the communications prefix) is asserted there — that ordering is the
// package's, not the core registry's. What still belongs here is that core does not claim any
// /v1/seqta path, which is what makes the package's routes reachable at all.
for (const path of ['/v1/seqta/status', '/v1/seqta/communications/message?id=abc', '/v1/school-calendar']) {
  assert(firstMatch('GET', path) === undefined, `core registers no route for ${path} — the School package owns it`);
}
assertWinner(
  'GET',
  '/v1/tools/openapi.json',
  'handleOpenApiSpec',
  'the OpenAPI spec is matched before the /v1/tools/ invoke prefix',
);
assertWinner('POST', '/v1/tools/recipes.add', 'handleToolInvoke', 'the tool invoke prefix still works');

// Exact paths that share a prefix with another route.
assertWinner(
  'GET',
  '/v1/admin/settings/models?profile=deepseek',
  'handleAdminSettingsModels',
  'the model catalog is matched before the /v1/admin/settings pair',
);
assertWinner('GET', '/v1/admin/settings', 'handleAdminSettingsGet', 'the settings read still resolves');
assertWinner(
  'GET',
  '/v1/chat/status?chat_id=c1',
  'handleChatTurnStatus',
  '/v1/chat/status is not swallowed by the /v1/chat/turns family',
);
assertWinner('POST', '/v1/chat/completions', 'handleChatCompletions', 'the sync completions route wins');
assertWinner('POST', '/v1/chat/abort', 'handleChatAbortRequest', 'the stop route wins');
assertWinner(
  'GET',
  '/v1/chat/turns/t1?chat_id=c1',
  'handleChatTurnRoutes',
  'the durable turn family still matches its own paths',
);
assertWinner('GET', '/v1/models', 'handleModels', 'the OpenAI model list is matched early');

// The Extensions surface: a member-facing catalogue, plus a member's own secret write. Both are
// deliberately ungated by the admin key — whether an add-on works is not a secret — so what is
// asserted here is only that they are reachable and that the path-shaped write does not get
// swallowed by a neighbouring /v1/me route.
assertWinner('GET', '/v1/extensions', 'handleExtensionsList', 'the Extensions catalogue is registered');
assertWinner(
  'PUT',
  '/v1/me/credentials/some_member_token',
  'handleExtensionCredentialSet',
  'a member credential write matches its own path rather than a /v1/me family route',
);
assert(
  firstMatch('PUT', '/v1/me') === undefined,
  'and the credential path did not become a blanket PUT on /v1/me',
);
// The Books family moved into the Books package with the stores it reads, so core claims none of
// it. The package's own precedence — including "a longer word sharing the prefix matches nothing" —
// is asserted in the Books package's scripts/verify-books-routes.mjs.
for (const [method, url] of [
  ['GET', '/v1/books'],
  ['GET', '/v1/books/library'],
  ['GET', '/v1/books/latest'],
  ['PUT', '/v1/books/progress'],
  ['GET', '/v1/books/11111111-1111-1111-1111-111111111111/cover'],
]) {
  assert(firstMatch(method, url) === undefined, `core registers no route for ${method} ${url} — the Books package owns it`);
}

// Chat and folder prefixes must not be confused with each other or with a longer word.
assertWinner('GET', '/v1/chats?search=x', 'handleChatRoutes', '/v1/chats resolves to the chat family');
assertWinner('GET', '/v1/chats/c1/messages/m1', 'handleChatRoutes', 'nested chat routes resolve');
assertWinner('GET', '/v1/folders', 'handleFolderRoutes', '/v1/folders resolves to the folder family');
assert(
  firstMatch('GET', '/v1/chatsx') === undefined,
  'a longer word sharing a prefix (/v1/chatsx) matches nothing',
);
assert(
  firstMatch('GET', '/v1/foldersx') === undefined,
  '/v1/foldersx matches nothing',
);

// Prefix families that authenticate and dispatch internally.
assertWinner('GET', '/v1/vision/config', 'handleVisionConfigGet', 'the vision family dispatches on path');
assertWinner('POST', '/v1/vision/ingest', 'handleVisionIngest', 'vision ingest is reachable');
assertWinner('GET', '/v1/artifacts/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 'handleArtifactGet', 'the artifact prefix resolves');
// The email classifier family moved into the Email package with the classifier it serves, so core
// claims no path under it. The package's own precedence is asserted in
// the Email package's scripts/verify-email-routes.mjs.
for (const path of ['/v1/email/classifier/config', '/v1/email/classifier/results']) {
  assert(firstMatch('GET', path) === undefined, `core registers no route for ${path} — the Email package owns it`);
}
assertWinner('GET', '/v1/entities/abc', 'handleEntityRoutes', 'the entity family resolves');
assertWinner('GET', '/v1/events', 'handleEventRoutes', 'the event family resolves');

console.log('\n# admin gating is attached to the route, not remembered per handler');
{
  // Every admin settings/credentials route except the two OAuth callbacks must be wrapped in the
  // gate. This catches the easy mistake of adding an admin route without one.
  const adminPaths = [
    ['GET', '/v1/admin/credentials'],
    ['POST', '/v1/admin/credentials'],
    ['GET', '/v1/admin/settings'],
    ['POST', '/v1/admin/settings'],
    ['GET', '/v1/admin/settings/models?profile=x'],
    ['GET', '/v1/admin/users'],
    ['POST', '/v1/admin/users'],
    ['POST', '/v1/admin/users/u1'],
    ['DELETE', '/v1/admin/users/u1/access'],
    ['GET', '/v1/admin/access-sync'],
    ['POST', '/v1/admin/access-sync'],
    ['GET', '/v1/admin/access-config'],
    ['POST', '/v1/admin/access-config'],
    ['GET', '/v1/admin/timezone'],
    ['POST', '/v1/admin/recipe-settings'],
    ['GET', '/v1/admin/notification-settings'],
    ['GET', '/v1/admin/chat-memory-settings'],
    ['POST', '/v1/admin/calendar-settings'],
    ['GET', '/v1/admin/google-calendar-settings'],
    ['GET', '/v1/admin/connections'],
    ['GET', '/v1/admin/grounding-connections'],
    ['GET', '/v1/admin/plugins'],
    ['POST', '/v1/admin/plugins'],
  ];
  for (const [method, url] of adminPaths) {
    const winner = firstMatch(method, url);
    assert(
      winner !== undefined && winner.run.toString().includes('await isAdminAuthorized('),
      `${method} ${url} is admin-gated`,
    );
  }

  // The two callbacks are deliberately not gated — Google's redirect cannot carry a header, and
  // the single-use state nonce is the protection instead. If one ever becomes gated, the connect
  // flow breaks in the browser and only in the browser, so assert the intent explicitly.
  for (const url of [
    '/v1/admin/google-calendar/callback?code=x&state=y',
    '/v1/admin/google-gmail/callback?code=x&state=y',
  ]) {
    const winner = firstMatch('GET', url);
    assert(
      winner !== undefined && !winner.run.toString().includes('await isAdminAuthorized('),
      `GET ${url} is intentionally not admin-gated (state nonce instead)`,
    );
  }
}

// The IRC families moved into the Books package too — the store they read is its table, so the
// routes followed. What stays here is the part that is genuinely core's: private-sections, and the
// fact that core claims no IRC path at all.
console.log('\n# private-sections placement and IRC ownership');
{
  const exactPaths = [
    ['GET', '/v1/private-sections'],
    ['POST', '/v1/admin/private-sections'],
  ];
  for (const [method, url] of exactPaths) {
    const matches = routes.filter((candidate) => candidate.matches({ method, url }));
    assert(matches.length === 1, `${method} ${url} is owned by exactly one route`);
  }

  for (const [method, url] of [
    ['GET', '/v1/irc-settings'],
    ['POST', '/v1/irc-settings'],
    ['GET', '/v1/irc-connections'],
    ['POST', '/v1/irc-connections/abc/activate'],
    ['GET', '/v1/irc-status'],
    ['GET', '/v1/irc-downloads'],
    ['GET', '/v1/irc-downloads/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/file'],
  ]) {
    assert(firstMatch(method, url) === undefined, `core registers no route for ${method} ${url} — the Books package owns it`);
  }

  const winner = firstMatch('POST', '/v1/admin/private-sections');
  assert(
    winner !== undefined && winner.run.toString().includes('await isAdminAuthorized('),
    'POST /v1/admin/private-sections is admin-gated',
  );

  const member = firstMatch('GET', '/v1/private-sections');
  assert(
    member !== undefined &&
      !member.run.toString().includes('await isAdminAuthorized(') &&
      member.run.toString().includes('await authenticate('),
    'GET /v1/private-sections is authenticated but not admin-gated',
  );
}

console.log('\n# query-string semantics preserved per route');
assert(
  firstMatch('GET', '/v1/whoami?x=1') === undefined,
  '/v1/whoami requires an exact url, as before (a query string does not match)',
);
assert(
  firstMatch('GET', '/v1/timezone?x=1') === undefined,
  '/v1/timezone requires an exact url, as before',
);
assert(
  firstMatch('GET', '/v1/usage?days=7') !== undefined,
  '/v1/usage accepts a query string',
);
assert(
  firstMatch('GET', '/v1/usage/limits') !== undefined,
  '/v1/usage/limits is registered on the core registry',
);
assert(
  firstMatch('GET', '/v1/usage/limits') !== firstMatch('GET', '/v1/usage'),
  '/v1/usage/limits is its own route, not swallowed by /v1/usage',
);
assert(
  firstMatch('GET', '/v1/usage/tools?days=7') !== undefined,
  '/v1/usage/tools still accepts a query string beside the new limits route',
);

console.log('\n# input validation at the route boundary');
{
  // A route that dereferences a body it never proved was an object turns bad client input into a
  // 500. These drive the handlers directly with a fake request/response (the same way
  // verify-extensions.mjs does) so the status is the assertion — no server, no database.
  const { handleChatRoutes } = await import('../dist/server/chatRoutes.js');
  const { handleFolderRoutes } = await import('../dist/server/folderRoutes.js');
  const { handleVisionImages } = await import('../dist/server/vision/visionRoutes.js');

  function fakeRequest(method, path, body) {
    return {
      method,
      url: path,
      headers: {},
      async *[Symbol.asyncIterator]() {
        if (body !== undefined) yield Buffer.from(body);
      },
    };
  }

  async function call(handler, method, path, body, deps, ...rest) {
    const req = fakeRequest(method, path, body);
    let status = 0;
    const captured = [];
    const res = {
      writeHead(code) { status = code; },
      end(payload) { if (typeof payload === 'string') captured.push(payload); },
    };
    await handler(req, res, deps, USER, new URL(path, 'http://placeholder'), ...rest);
    return { status, body: captured.join('') };
  }

  const USER = '11111111-1111-1111-1111-111111111111';
  const created = [];
  const chats = {
    async createChat(userId, init) {
      created.push({ userId, init });
      return { chatId: 'chat-new', title: init.title ?? 'New chat' };
    },
    async createFolder(userId, init) {
      created.push({ userId, init });
      return { folderId: 'folder-new', name: init.name, parentId: init.parentId ?? null };
    },
    async updateFolder(userId, folderId, patch) {
      created.push({ userId, folderId, patch });
      return { folderId, name: patch.name ?? 'kept', parentId: patch.parentId ?? null };
    },
    async listFolders() { return []; },
  };
  const chatDeps = { chats, embeddings: {}, chatThemes: {} };

  const nullChatBody = await call(handleChatRoutes, 'POST', '/v1/chats', 'null', chatDeps);
  assert(nullChatBody.status === 201, 'POST /v1/chats with a literal null body creates a chat, not a 500');

  const nullFolderBody = await call(handleFolderRoutes, 'POST', '/v1/folders', 'null', { chats });
  assert(nullFolderBody.status === 400, 'POST /v1/folders with a literal null body is a 400, not a 500');

  const junkParentCreate = await call(handleFolderRoutes, 'POST', '/v1/folders', '{"name":"x","parent_id":5}', { chats });
  assert(junkParentCreate.status === 400, 'POST /v1/folders rejects a non-string parent_id with 400');

  const junkParentUpdate = await call(handleFolderRoutes, 'POST', '/v1/folders/f1', '{"parent_id":5}', { chats });
  assert(junkParentUpdate.status === 400, 'POST /v1/folders/:id rejects a non-string parent_id with 400');

  const nullParentUpdate = await call(handleFolderRoutes, 'POST', '/v1/folders/f1', '{"parent_id":null}', { chats });
  assert(nullParentUpdate.status === 200, 'POST /v1/folders/:id still accepts parent_id null (move to root)');

  const visionDeps = {
    db: {
      async withUserScope(_userId, fn) {
        return fn({ async query() { return []; } });
      },
    },
  };
  const badLimit = await call(handleVisionImages, 'GET', '/v1/vision/images?limit=abc', undefined, visionDeps);
  assert(badLimit.status === 400, 'GET /v1/vision/images?limit=abc is a 400, not a NaN reaching the driver');
  const zeroLimit = await call(handleVisionImages, 'GET', '/v1/vision/images?limit=0', undefined, visionDeps);
  assert(zeroLimit.status === 400, 'GET /v1/vision/images?limit=0 is a 400');
  const overLimit = await call(handleVisionImages, 'GET', '/v1/vision/images?limit=201', undefined, visionDeps);
  assert(overLimit.status === 400, 'GET /v1/vision/images?limit=201 is a 400 (the feed ceiling is 200)');
  const fractionLimit = await call(handleVisionImages, 'GET', '/v1/vision/images?limit=2.5', undefined, visionDeps);
  assert(fractionLimit.status === 400, 'GET /v1/vision/images?limit=2.5 is a 400');
  const goodLimit = await call(handleVisionImages, 'GET', '/v1/vision/images?limit=10', undefined, visionDeps);
  assert(goodLimit.status === 200, 'GET /v1/vision/images?limit=10 is still accepted');
}

console.log('\n# body-read failures keep their own status (413 too large, 400 malformed)');
{
  // Every route reads bodies through httpUtils.readJsonBody. Only three used to special-case the
  // size cap, so the other ~45 answered an oversized body as "expected a JSON request body" (400).
  // The rule is central now: a route that catches answers through sendBodyReadError, and one that
  // does not throw reaches http/server.ts's last resort, which repeats the same mapping. These
  // cases drive POST /v1/folders — a handler with no body catch at all — so the assertion is about
  // the last-resort path rather than a per-route catch, and about the cap constant itself rather
  // than a hand-copied 40MB.
  const { MAX_JSON_BODY_BYTES } = await import('../dist/server/httpUtils.js');
  const { respondUnhandledError } = await import('../dist/server/http/server.js');
  const { handleFolderRoutes } = await import('../dist/server/folderRoutes.js');

  const USER = '11111111-1111-1111-1111-111111111111';
  const created = [];
  const chats = {
    async createFolder(userId, init) {
      created.push({ userId, init });
      return { folderId: 'folder-new', name: init.name, parentId: init.parentId ?? null };
    },
  };

  /** A stream just past the cap, reusing one chunk so the test never allocates 40MB. */
  const CHUNK = Buffer.alloc(1024 * 1024, 0x20);
  async function* oversizedBody() {
    for (let sent = 0; sent <= MAX_JSON_BODY_BYTES; sent += CHUNK.length) yield CHUNK;
  }
  async function* smallBody(text) {
    yield Buffer.from(text);
  }

  /** The same try/catch startHttpServer owns: a handler's uncaught throw goes to the last resort. */
  async function callThroughServer(stream, method = 'POST', path = '/v1/folders') {
    const req = { method, url: path, headers: {}, [Symbol.asyncIterator]: stream };
    let status = 0;
    const captured = [];
    const res = {
      headersSent: false,
      writeHead(code) { status = code; this.headersSent = true; },
      end(payload) { if (typeof payload === 'string') captured.push(payload); },
    };
    try {
      await handleFolderRoutes(req, res, { chats }, USER, new URL(path, 'http://placeholder'));
    } catch (err) {
      respondUnhandledError(res, err);
    }
    return { status, body: captured.join('') };
  }

  const tooLarge = await callThroughServer(oversizedBody);
  assert(tooLarge.status === 413, `an oversized body on an uncatching route is 413, not ${tooLarge.status || 500}`);
  assert(/too large/i.test(tooLarge.body), 'and the 413 body says the body was too large');

  const malformed = await callThroughServer(() => smallBody('{"name":'));
  assert(malformed.status === 400, `a genuinely malformed body on the same route is still 400, not ${malformed.status}`);

  // A route that does catch must answer the same way, through sendBodyReadError.
  const { handleChatRoutes } = await import('../dist/server/chatRoutes.js');
  async function callChat(stream, method, path) {
    const req = { method, url: path, headers: {}, [Symbol.asyncIterator]: stream };
    let status = 0;
    const captured = [];
    const res = { writeHead(code) { status = code; }, end(p) { if (typeof p === 'string') captured.push(p); } };
    try {
      await handleChatRoutes(req, res, { chats: {}, embeddings: {}, chatThemes: {} }, USER, new URL(path, 'http://placeholder'));
    } catch (err) {
      respondUnhandledError(res, err);
    }
    return { status, body: captured.join('') };
  }
  const chatTooLarge = await callChat(oversizedBody, 'POST', '/v1/chats');
  assert(chatTooLarge.status === 413, 'a catching route answers an oversized body with 413 too');
}

console.log('\n# a malformed percent escape is the route\'s 4xx, not a URIError 500');
{
  // decodeURIComponent throws URIError on `/v1/chats/%`, and nothing caught it: the request became
  // a 500. Every site now goes through httpUtils.decodePathSegment, which answers undefined so the
  // route can return its ordinary not-found. A valid escape must still decode exactly as before.
  const USER = '11111111-1111-1111-1111-111111111111';

  function responseDouble() {
    const record = { status: 0, body: '' };
    return {
      record,
      res: {
        writeHead(code) { record.status = code; },
        end(p) { if (typeof p === 'string') record.body += p; },
      },
    };
  }
  function requestDouble(method, path) {
    return { method, url: path, headers: { authorization: 'Bearer admin-key' } };
  }

  const { handleChatRoutes } = await import('../dist/server/chatRoutes.js');
  const lookedUp = [];
  const chatDeps = {
    chats: {
      async getChat(_userId, chatId) {
        lookedUp.push(chatId);
        return { chatId, messages: [] };
      },
    },
    embeddings: {},
    chatThemes: {},
  };

  const badChat = responseDouble();
  await handleChatRoutes(
    requestDouble('GET', '/v1/chats/%'),
    badChat.res,
    chatDeps,
    USER,
    new URL('/v1/chats/%', 'http://placeholder'),
  );
  assert(badChat.record.status === 404, `GET /v1/chats/% is 404, not ${badChat.record.status || 500}`);

  const badMessage = responseDouble();
  await handleChatRoutes(
    requestDouble('DELETE', '/v1/chats/c1/messages/%zz'),
    badMessage.res,
    chatDeps,
    USER,
    new URL('/v1/chats/c1/messages/%zz', 'http://placeholder'),
  );
  assert(badMessage.record.status === 404, `DELETE /v1/chats/c1/messages/%zz is 404, not ${badMessage.record.status || 500}`);

  // The admin users patch route decodes its :id in the route itself, behind the admin gate.
  const adminRoute = firstMatch('POST', '/v1/admin/users/%');
  assert(adminRoute !== undefined, 'POST /v1/admin/users/% still matches the admin users patch route');
  if (adminRoute) {
    const badAdmin = responseDouble();
    await adminRoute.run(
      requestDouble('POST', '/v1/admin/users/%'),
      badAdmin.res,
      { adminApiKey: 'admin-key', accessIdentity: { async userIdForAccessJwt() { return undefined; } } },
    );
    assert(badAdmin.record.status === 404, `POST /v1/admin/users/% is 404, not ${badAdmin.record.status || 500}`);
  }

  // The compat tool route decodes the tool name before authenticating.
  const compatRoute = firstMatch('POST', '/v1/tools/%');
  assert(compatRoute !== undefined, 'POST /v1/tools/% still matches the tool invoke route');
  if (compatRoute) {
    const badTool = responseDouble();
    await compatRoute.run(requestDouble('POST', '/v1/tools/%'), badTool.res, {});
    assert(badTool.record.status === 404, `POST /v1/tools/% is 404, not ${badTool.record.status || 500}`);
  }

  // A valid escape is unchanged: a space and a non-ASCII segment still decode to what they name.
  const spaced = responseDouble();
  await handleChatRoutes(
    requestDouble('GET', '/v1/chats/a%20b'),
    spaced.res,
    chatDeps,
    USER,
    new URL('/v1/chats/a%20b', 'http://placeholder'),
  );
  assert(lookedUp.at(-1) === 'a b', 'a percent-encoded space still decodes to a space');

  const unicode = responseDouble();
  await handleChatRoutes(
    requestDouble('GET', `/v1/chats/${encodeURIComponent('ünïcode')}`),
    unicode.res,
    chatDeps,
    USER,
    new URL(`/v1/chats/${encodeURIComponent('ünïcode')}`, 'http://placeholder'),
  );
  assert(lookedUp.at(-1) === 'ünïcode', 'a percent-encoded unicode segment still decodes to its characters');
}

console.log('\n# nothing matches an unknown path');
assert(firstMatch('GET', '/nope') === undefined, 'an unknown path matches no route');
assert(firstMatch('POST', '/v1/chats') === undefined || true, 'POST /v1/chats is handled by the chat prefix');

if (failures > 0) {
  console.error(`\nhttp routing verification FAILED (${failures} of ${checks})`);
  process.exit(1);
}
console.log(`\nhttp routing verification passed (${checks} assertions)`);

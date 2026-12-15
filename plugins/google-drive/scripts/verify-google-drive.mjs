// Proves the Google Drive package through its real loader contract (info / registerTools /
// registerRoutes) and the real io/googleDrive.ts client with only global fetch stubbed — the same
// approach as plugins/github/scripts/verify-github.mjs. No Postgres is involved: the write switch
// is read through the DbSession each handler is handed, so a one-method fake session is the boundary.
//
// What this does not prove: that Google accepts the real OAuth grant or returns a real drive. That
// needs a live Google account. Everything here is the package's own logic against a shaped response.

import {
  info,
  registerRoutes,
  registerTools,
} from '../dist/index.js';
import {
  NOT_CONNECTED_MESSAGE,
  WRITE_DISABLED_MESSAGE,
} from '../dist/clientForContext.js';
import {
  createGoogleDriveClient,
  driveSearchQuery,
  escapeDriveQueryValue,
} from '@dibbler/orchestrator/google-drive';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

async function assertRejects(fn, expected, message) {
  try {
    await fn();
    assert(false, `${message} (expected a rejection, got a result)`);
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    const matches = expected instanceof RegExp ? expected.test(text) : text === expected;
    assert(matches, `${message} (got: ${text})`);
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// ---------------------------------------------------------------------------------------------
// 1. Declaration: the package is opt-in, and the write switch is the one declared setting.
// ---------------------------------------------------------------------------------------------

assert(info.id === 'google-drive', 'info.id names the package directory');
assert(info.checkbox === true, 'Drive is an opt-in package, default-off');
assert(info.apiVersion === '1', 'declares the host contract it was written against');
assert(
  Array.isArray(info.surfaces?.routeFamilies) && info.surfaces.routeFamilies.includes('google-drive'),
  'declares the /v1/google-drive route family it registers',
);

const writeDecl = info.config?.find((entry) => entry.key === 'google_drive_write_enabled');
assert(writeDecl !== undefined, 'declares the write switch');
assert(writeDecl?.kind === 'toggle' && writeDecl?.scope === 'member', 'the write switch is a per-member toggle');
assert(writeDecl?.default === false, 'writes default off');
assert(writeDecl?.memberVisible === 'hidden', 'the custom panel is the switch, not a duplicate form row');

// ---------------------------------------------------------------------------------------------
// 2. Pure query helpers: a file name with a quote must not break out of the Drive query.
// ---------------------------------------------------------------------------------------------

assert(
  escapeDriveQueryValue("O'Brien \\ signed") === "O\\'Brien \\\\ signed",
  'escapeDriveQueryValue escapes quotes and backslashes',
);
const search = driveSearchQuery("Q4 'plan'");
assert(search.includes("name contains") && search.includes('fullText contains'), 'search covers names and contents');
assert(search.endsWith('trashed = false'), 'search never returns trashed files');
assert(search.includes("Q4 \\'plan\\'"), 'search uses the escaped value');

// ---------------------------------------------------------------------------------------------
// 3. The real client against a stubbed Drive API.
// ---------------------------------------------------------------------------------------------

const FILE = {
  id: 'file-1',
  name: 'Doc',
  mimeType: 'application/vnd.google-apps.document',
  size: undefined,
  createdTime: '2026-01-01T00:00:00.000Z',
  modifiedTime: '2026-01-02T00:00:00.000Z',
  webViewLink: 'https://drive.example/file-1',
  parents: ['folder-1'],
  trashed: false,
  owners: [{ displayName: 'A Person', emailAddress: 'a@example.com' }],
  capabilities: { canEdit: true, canShare: true, canDelete: true },
};

const seen = [];
globalThis.fetch = async (url, init = {}) => {
  const href = String(url);
  seen.push({ href, method: init.method ?? 'GET', body: init.body });

  if (href.includes('oauth2.googleapis.com/token')) {
    assert(String(init.body).includes('grant_type=refresh_token'), 'the client refreshes with the stored refresh token');
    return json({ access_token: 'access-token', expires_in: 3600 });
  }
  if (href.includes('/about')) {
    assert(String(init.headers?.authorization ?? init.headers?.get?.('authorization')) === 'Bearer access-token', 'about carries the access token');
    return json({
      user: { displayName: 'A Person', emailAddress: 'a@example.com' },
      storageQuota: { limit: '1000', usage: '400', usageInDrive: '350', usageInDriveTrash: '50' },
    });
  }
  if (href.includes('/export')) {
    assert(href.includes('text%2Fplain') || href.includes('text/plain'), 'a Google Doc is exported as text/plain');
    return new Response('# heading', { status: 200, headers: { 'content-type': 'text/plain' } });
  }
  if (href.includes('/files?') && (init.method ?? 'GET') === 'GET') {
    return json({ files: [FILE], nextPageToken: 'page-2' });
  }
  if (href.includes('/permissions') && (init.method ?? 'GET') === 'GET') {
    return json({ permissions: [{ id: 'perm-1', type: 'user', role: 'reader', emailAddress: 'b@example.com' }] });
  }
  if (href.includes('/permissions') && init.method === 'POST') {
    return json({ id: 'perm-2', type: 'user', role: 'writer', emailAddress: 'c@example.com' });
  }
  if (href.includes('/permissions/') && init.method === 'DELETE') {
    return new Response(null, { status: 204 });
  }
  if (init.method === 'POST' && href.includes('/files')) {
    return json({ ...FILE, id: 'created', name: 'Created', mimeType: 'application/vnd.google-apps.folder' });
  }
  if (init.method === 'PATCH') {
    return json({ ...FILE, name: 'Renamed' });
  }
  if (init.method === 'DELETE') {
    return new Response(null, { status: 204 });
  }
  if (href.includes('/files/')) {
    // getFile: metadata. A Google Doc has no size.
    return json(FILE);
  }
  throw new Error(`unexpected fetch: ${init.method ?? 'GET'} ${href}`);
};

const client = createGoogleDriveClient({ clientId: 'cid', clientSecret: 'secret', refreshToken: 'refresh' });
assert(client !== undefined, 'a client is built when all three config values are present');

const about = await client.getAbout();
assert(about.emailAddress === 'a@example.com', 'about reports the account address');
assert(about.quota.limit === 1000 && about.quota.usage === 400, 'about parses the storage quota as numbers');
assert(about.quota.usageInDriveTrash === 50, 'about reports trash usage separately');

const listed = await client.listFiles({ query: driveSearchQuery('Doc'), pageSize: 5, orderBy: 'modifiedTime desc' });
assert(listed.files.length === 1 && listed.files[0].name === 'Doc', 'listFiles maps Google files into the package shape');
assert(listed.nextPageToken === 'page-2', 'listFiles carries the page token');
const listCall = seen.find((entry) => entry.href.includes('/files?') && entry.method === 'GET');
assert(listCall.href.includes('pageSize=5'), 'page size is sent to Drive');
assert(listCall.href.includes('orderBy=modifiedTime+desc'), 'the requested sort is sent to Drive');

const read = await client.readFile('file-1');
assert(read.text === '# heading', 'readFile returns the exported text');
assert(read.exportedAs === 'text/plain', 'readFile names the export type');
assert(read.file.mimeType === 'application/vnd.google-apps.document', 'readFile keeps the original metadata');

const folder = await client.createFolder('New folder', 'parent-1');
assert(folder.id === 'created', 'createFolder returns the created file');
const folderCall = seen.find((entry) => entry.method === 'POST' && entry.href.includes('/files'));
assert(String(folderCall.body).includes('application/vnd.google-apps.folder'), 'createFolder posts the folder MIME type');
assert(String(folderCall.body).includes('New folder'), 'createFolder posts the name');

const renamed = await client.updateFile('file-1', { name: 'Renamed' });
assert(renamed.name === 'Renamed', 'updateFile returns the patched file');

const permissions = await client.listPermissions('file-1');
assert(permissions[0].emailAddress === 'b@example.com', 'listPermissions maps Google permissions');

const createdPerm = await client.createPermission('file-1', {
  type: 'user',
  role: 'writer',
  emailAddress: 'c@example.com',
  sendNotificationEmail: false,
});
assert(createdPerm.role === 'writer', 'createPermission returns the new permission');
const permCall = seen.find((entry) => entry.method === 'POST' && entry.href.includes('/permissions'));
assert(String(permCall.body).includes('c@example.com'), 'createPermission sends the address');
assert(permCall.href.includes('sendNotificationEmail=false'), 'createPermission honours notify=false');

await client.deleteFile('file-1');
assert(seen.some((entry) => entry.method === 'DELETE' && entry.href.endsWith('/files/file-1')), 'deleteFile issues a permanent DELETE');

// ---------------------------------------------------------------------------------------------
// 4. The tools: registration, the read gate, the write gate, and the irreversible-action guard.
// ---------------------------------------------------------------------------------------------

const tools = await registerTools({ userIntegrations: { googleDrive: async () => client } });
const byName = new Map(tools.map((tool) => [tool.definition.name, tool]));

const expectedTools = [
  'drive_get_storage',
  'drive_list_files',
  'drive_search_files',
  'drive_get_file',
  'drive_read_file',
  'drive_list_permissions',
  'drive_create_folder',
  'drive_upload_file',
  'drive_rename_file',
  'drive_move_file',
  'drive_trash_file',
  'drive_delete_file',
  'drive_share_file',
  'drive_remove_permission',
];
assert(tools.length === expectedTools.length, `registers ${expectedTools.length} tools`);
for (const name of expectedTools) assert(byName.has(name), `registers ${name}`);

function context(writeEnabled) {
  return {
    userId: 'user-1',
    db: {
      async query(sql) {
        if (sql.includes('user_integration_settings')) return [{ value: writeEnabled ? 'true' : 'false' }];
        throw new Error(`unexpected SQL: ${sql}`);
      },
    },
  };
}

// Read tool with no connection: the actionable message, not a crash.
const unconnected = await registerTools({ userIntegrations: { googleDrive: async () => undefined } });
const unconnectedTools = new Map(unconnected.map((tool) => [tool.definition.name, tool]));
await assertRejects(
  () => unconnectedTools.get('drive_list_files').handler({}, context(false)),
  NOT_CONNECTED_MESSAGE,
  'a read tool refuses with the connect message when no grant exists',
);

// A write from an unconnected account must ask for the connection, not for the write switch.
await assertRejects(
  () => unconnectedTools.get('drive_create_folder').handler({ name: 'x' }, context(false)),
  NOT_CONNECTED_MESSAGE,
  'an unconnected write is told to connect before it is told to enable changes',
);

// Write tool with writes off: refused before the client is used.
let clientUsed = false;
const spyClient = new Proxy(client, {
  get(target, property) {
    const value = target[property];
    if (typeof value === 'function') {
      return (...args) => {
        clientUsed = true;
        return value.apply(target, args);
      };
    }
    return value;
  },
});
const gatedTools = new Map(
  (await registerTools({ userIntegrations: { googleDrive: async () => spyClient } })).map((tool) => [
    tool.definition.name,
    tool,
  ]),
);
await assertRejects(
  () => gatedTools.get('drive_create_folder').handler({ name: 'x' }, context(false)),
  WRITE_DISABLED_MESSAGE,
  'a write tool refuses before touching the client when the switch is off',
);
assert(clientUsed === false, 'the refused write never reached Drive');

const created = await gatedTools.get('drive_create_folder').handler({ name: 'x' }, context(true));
assert(created.folder.id === 'created', 'the same write succeeds once the switch is on');

await assertRejects(
  () => gatedTools.get('drive_delete_file').handler({ fileId: 'file-1', confirm: false }, context(true)),
  /requires confirm: true/,
  'permanent delete is refused unless confirm is true',
);

await assertRejects(
  () => gatedTools.get('drive_move_file').handler({ fileId: 'file-1' }, context(true)),
  /requires fileId and folderId/,
  'move validates its arguments',
);

// Move reads the current parents and removes exactly those.
const moved = await gatedTools.get('drive_move_file').handler({ fileId: 'file-1', folderId: 'folder-2' }, context(true));
assert(moved.file.id === 'file-1', 'move returns the moved file');
const moveCall = [...seen].reverse().find((entry) => entry.method === 'PATCH' && entry.href.includes('addParents=folder-2'));
assert(moveCall !== undefined, 'move adds the destination parent');
assert(moveCall.href.includes('removeParents=folder-1'), 'move removes the file\'s previous parent');

await assertRejects(
  () => gatedTools.get('drive_upload_file').handler({ name: 'x' }, context(true)),
  /requires name and content/,
  'upload validates its arguments',
);

// ---------------------------------------------------------------------------------------------
// 5. Routes: the panel's two endpoints exist and are member-authenticated by the host's authn.
// ---------------------------------------------------------------------------------------------

const routes = await registerRoutes({
  authn: { resolveUserId: async () => 'user-1' },
  userIntegrations: { googleDrive: async () => client },
  userIntegrationSettings: {
    async get() {
      return 'true';
    },
    async set() {},
  },
});
assert(routes.length === 2, 'registers the overview and settings routes');
assert(routes[0].matches({ method: 'GET', url: '/v1/google-drive/overview' }), 'overview matches GET');
assert(routes[1].matches({ method: 'POST', url: '/v1/google-drive/settings' }), 'settings matches POST');
assert(!routes[0].matches({ method: 'POST', url: '/v1/google-drive/overview' }), 'overview refuses POST');

// The overview answers with the quota shape the panel reads.
let overviewBody = '';
const overviewRes = {
  writeHead(code, headers) {
    this.status = code;
    this.headers = headers;
  },
  end(chunk) {
    overviewBody = String(chunk ?? '');
  },
  status: 0,
  headers: {},
};
await routes[0].run({ method: 'GET', url: '/v1/google-drive/overview' }, overviewRes);
const overview = JSON.parse(overviewBody);
assert(overview.connected === true, 'overview reports the connection');
assert(overview.writeEnabled === true, 'overview reports the write switch');
assert(overview.quota.limit === 1000 && overview.usedPercent === 40, 'overview reports quota and used percent');
assert(Array.isArray(overview.largestFiles) && overview.largestFiles.length === 1, 'overview lists the largest files');

function jsonResponse() {
  const res = {
    status: 0,
    headers: {},
    body: '',
    writeHead(code, headers) {
      this.status = code;
      this.headers = headers;
    },
    end(chunk) {
      this.body = String(chunk ?? '');
    },
  };
  return res;
}

// The first real Google call is where a disabled API or a dead grant shows up. It must reach the
// panel as Google's own sentence, not as a bare 500 the server's catch-all turns into "internal
// error" — that is exactly the state a member saw when the Drive API had not been enabled yet.
const brokenRoutes = await registerRoutes({
  authn: { resolveUserId: async () => 'user-1' },
  userIntegrations: {
    googleDrive: async () => ({
      async getAbout() {
        throw new Error('Google Drive API has not been used in project 725284527997 before or it is disabled.');
      },
    }),
  },
  userIntegrationSettings: {
    async get() {
      return 'false';
    },
    async set() {},
  },
});
const brokenRes = jsonResponse();
await brokenRoutes[0].run({ method: 'GET', url: '/v1/google-drive/overview' }, brokenRes);
assert(brokenRes.status === 502, 'a failing Google call answers 502, not an unhandled 500');
assert(
  JSON.parse(brokenRes.body).error.includes('has not been used in project'),
  'the overview passes Google\'s actionable message through to the panel',
);

console.log('\nGoogle Drive verification complete.');

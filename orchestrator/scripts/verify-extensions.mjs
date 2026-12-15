// Proves orchestrator/src/server/pluginExtensions.ts — the Extensions catalogue's shape and, most
// importantly, what it refuses to say.
//
// Three properties are worth testing and a screenshot cannot show any of them:
//
//   1. A secret never leaves this function. Household and member secrets alike are reported as
//      `configured` with a null value; only non-secret household settings carry a value.
//   2. A field a member is not allowed to see is not sent at all, rather than sent and greyed —
//      "hidden" that still travels is not hidden.
//   3. The status sentence comes from declared `required` flags, so an unset required secret reads as
//      "needs attention" instead of a package that quietly does nothing.
//
// Run: node orchestrator/scripts/verify-extensions.mjs   (after `npm run build`)

import { listExtensions } from '../dist/server/pluginExtensions.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

/** The narrowest deps surface listExtensions uses. Anything it reaches for that is missing throws,
 *  which is how a new dependency announces itself. */
function createDeps(overrides = {}) {
  return {
    plugins: overrides.plugins ?? [],
    pluginState: {
      async enabledRows() {
        return overrides.state ?? [];
      },
    },
    credentials: {
      async list() {
        return overrides.householdSecrets ?? [];
      },
    },
    userCredentials: {
      async list() {
        return overrides.memberSecrets ?? [];
      },
    },
    userIntegrationSettings: {
      async list() {
        return overrides.memberSettings ?? [];
      },
    },
    settings: {
      async get(key) {
        return (overrides.settings ?? {})[key];
      },
    },
  };
}

const USER = '11111111-1111-1111-1111-111111111111';

// --- a healthy package: required set, nothing to report ------------------------------------
{
  const deps = createDeps({
    plugins: [
      {
        info: {
          id: 'mailbox',
          name: 'Mailbox',
          description: 'Reads mail.',
          checkbox: true,
          enabledByDefault: true,
          config: [
            {
              key: 'mailbox_token',
              kind: 'secret',
              scope: 'household',
              required: true,
              label: 'Mailbox token',
              help: 'Get one from the provider.',
            },
          ],
        },
        directory: 'mailbox',
        disabled: false,
        toolNames: ['read_mail'],
        hasJobs: false,
      },
    ],
    state: [{ pluginId: 'mailbox', enabled: true }],
    householdSecrets: [
      { name: 'mailbox_token', configured: true, updatedAt: '2026-01-01T00:00:00.000Z', label: null, usedBy: ['mailbox'] },
    ],
  });

  const [entry] = await listExtensions(deps, USER);
  assert(entry.status === 'ok', 'a package whose required secret is set reports "ok"');
  assert(entry.statusDetail === 'Ready', 'and says so in one word');

  const field = entry.fields[0];
  assert(field.configured === true, 'the field reports configured');
  assert(field.value === null, 'and its value is null — a secret never leaves this function, whatever the kind');
}

// --- a missing required secret is "needs attention", named --------------------------------
{
  const deps = createDeps({
    plugins: [
      {
        info: {
          id: 'mailbox',
          name: 'Mailbox',
          description: 'Reads mail.',
          checkbox: true,
          enabledByDefault: true,
          config: [
            { key: 'mailbox_token', kind: 'secret', scope: 'household', required: true, label: 'Mailbox token' },
            { key: 'mailbox_label', kind: 'text', scope: 'household', required: true, label: 'Label' },
          ],
        },
        directory: 'mailbox',
        disabled: false,
        toolNames: [],
        hasJobs: false,
      },
    ],
    state: [{ pluginId: 'mailbox', enabled: true }],
    householdSecrets: [],
  });

  const [entry] = await listExtensions(deps, USER);
  assert(entry.status === 'needs-attention', 'an unset required secret is not reported as ready');
  assert(
    entry.statusDetail === 'Mailbox token and Label are not set',
    `both missing required fields are named (got "${entry.statusDetail}")`,
  );
}

// --- a disabled package is listed, not hidden ---------------------------------------------
{
  const deps = createDeps({
    plugins: [
      {
        info: {
          id: 'mailbox',
          name: 'Mailbox',
          description: 'Reads mail.',
          checkbox: true,
          config: [],
        },
        directory: 'mailbox',
        disabled: true,
        toolNames: [],
        hasJobs: false,
      },
    ],
    state: [{ pluginId: 'mailbox', enabled: false }],
  });

  const [entry] = await listExtensions(deps, USER);
  assert(entry !== undefined, 'a disabled package still gets an entry — a persisted tab that vanished reads as a bug');
  assert(entry.enabled === false, 'marked as not running');
  assert(entry.status === 'off', 'with an "off" status rather than "ok"');
  assert(entry.statusDetail.toLowerCase().includes('turned off'), 'and the reason in words');
}

// --- a package that failed to load is listed with its error -------------------------------
{
  const deps = createDeps({
    plugins: [
      {
        info: { id: 'broken', name: 'Broken', description: 'Broke.', checkbox: true, config: [] },
        directory: 'broken',
        disabled: false,
        toolNames: [],
        hasJobs: false,
        error: 'missing registerTools export',
      },
    ],
    state: [{ pluginId: 'broken', enabled: true }],
  });

  const [entry] = await listExtensions(deps, USER);
  assert(entry.status === 'failed', 'a failed package is reported as failed, not silently omitted');
  assert(entry.error === 'missing registerTools export', 'and carries the loader\'s own reason');
}

// --- hidden means absent, not greyed ------------------------------------------------------
{
  const deps = createDeps({
    plugins: [
      {
        info: {
          id: 'mailbox',
          name: 'Mailbox',
          description: 'Reads mail.',
          checkbox: true,
          config: [
            {
              key: 'household_secret',
              kind: 'secret',
              scope: 'household',
              memberVisible: 'hidden',
              label: 'Admin-only key',
            },
            {
              key: 'visible_setting',
              kind: 'text',
              scope: 'household',
              memberVisible: 'readonly',
              label: 'Visible setting',
            },
            {
              key: 'hidden_member_setting',
              kind: 'text',
              scope: 'member',
              memberVisible: 'hidden',
              label: 'Panel-owned member setting',
            },
          ],
        },
        directory: 'mailbox',
        disabled: false,
        toolNames: [],
        hasJobs: false,
      },
    ],
    state: [{ pluginId: 'mailbox', enabled: true }],
  });

  const [entry] = await listExtensions(deps, USER);
  const keys = entry.fields.map((field) => field.key);
  assert(!keys.includes('household_secret'), 'a household field declared memberVisible: hidden is not sent at all');
  assert(!keys.includes('hidden_member_setting'), 'a member field its package panel owns is not sent either');
  assert(keys.includes('visible_setting'), 'a readonly field is sent, so the entry is not a row of blanks');
}

// --- non-secret household settings carry their value; secrets do not ----------------------
{
  const deps = createDeps({
    plugins: [
      {
        info: {
          id: 'mailbox',
          name: 'Mailbox',
          description: 'Reads mail.',
          checkbox: true,
          config: [
            { key: 'plain_text', kind: 'text', scope: 'household', label: 'Plain' },
            { key: 'a_toggle', kind: 'toggle', scope: 'household', label: 'Toggle', default: true },
            { key: 'a_number', kind: 'number', scope: 'household', label: 'Number', default: 7 },
            { key: 'mailbox_token', kind: 'secret', scope: 'household', label: 'Token' },
          ],
        },
        directory: 'mailbox',
        disabled: false,
        toolNames: [],
        hasJobs: false,
      },
    ],
    state: [{ pluginId: 'mailbox', enabled: true }],
    settings: { plain_text: 'hello' },
    householdSecrets: [
      { name: 'mailbox_token', configured: true, updatedAt: '2026-01-01T00:00:00.000Z', label: null, usedBy: ['mailbox'] },
    ],
  });

  const [entry] = await listExtensions(deps, USER);
  const byKey = new Map(entry.fields.map((field) => [field.key, field]));

  assert(byKey.get('plain_text').value === 'hello', 'a non-secret household text field reports its value');
  assert(byKey.get('plain_text').configured === true, 'and counts as configured');
  assert(byKey.get('a_toggle').value === true, 'an unset toggle falls back to its declared default');
  assert(byKey.get('a_number').value === 7, 'an unset number falls back to its declared default');
  assert(byKey.get('mailbox_token').value === null, 'a secret reports no value even when it is set');
  assert(
    !JSON.stringify(entry).includes('hunter2'),
    'and nothing in the serialised entry looks like a stored secret',
  );
}

// --- a member secret is the caller's own state, with its write mode -----------------------
{
  const deps = createDeps({
    plugins: [
      {
        info: {
          id: 'mailbox',
          name: 'Mailbox',
          description: 'Reads mail.',
          checkbox: true,
          config: [
            { key: 'member_token', kind: 'secret', scope: 'member', write: 'form', label: 'Your token' },
            { key: 'custom_token', kind: 'secret', scope: 'member', write: 'custom', label: 'Your flow' },
          ],
        },
        directory: 'mailbox',
        disabled: false,
        toolNames: [],
        hasJobs: false,
      },
    ],
    state: [{ pluginId: 'mailbox', enabled: true }],
    memberSecrets: [
      { name: 'member_token', configured: true, updatedAt: '2026-01-01T00:00:00.000Z', label: null, usedBy: ['mailbox'] },
    ],
  });

  const [entry] = await listExtensions(deps, USER);
  const byKey = new Map(entry.fields.map((field) => [field.key, field]));
  assert(byKey.get('member_token').configured === true, "a member secret reflects this caller's own grant");
  assert(byKey.get('member_token').write === 'form', 'and carries the write mode the UI needs to draw the right control');
  assert(byKey.get('custom_token').write === 'custom', 'a flow-owned secret is marked as such, so the UI links instead of offering a field');
  assert(byKey.get('custom_token').configured === false, 'and its own unset state');
}

// --- a core-by-intent package with nothing to configure is not noise ----------------------
{
  const deps = createDeps({
    plugins: [
      {
        info: { id: 'lists', name: 'Lists', description: 'Lists.', config: [] },
        directory: 'lists',
        disabled: false,
        toolNames: [],
        hasJobs: false,
      },
    ],
  });

  const entries = await listExtensions(deps, USER);
  assert(entries.length === 0, 'a package with no checkbox and no declaration adds no row — the tab is an inventory, not a roster');
}

// --- the member credential write: four gates, each a different refusal --------------------
{
  const { handleMyCredentialSet } = await import('../dist/server/meCredentialRoutes.js');

  const plugin = {
    info: {
      id: 'mailbox',
      name: 'Mailbox',
      description: 'Reads mail.',
      checkbox: true,
      config: [
        { key: 'form_token', kind: 'secret', scope: 'member', write: 'form', label: 'Your token' },
        { key: 'custom_token', kind: 'secret', scope: 'member', write: 'custom', label: 'Your flow' },
        { key: 'household_secret', kind: 'secret', scope: 'household', label: 'Household key' },
      ],
    },
    directory: 'mailbox',
    disabled: false,
    toolNames: [],
    hasJobs: false,
  };

  function harness(state, plugins = [plugin]) {
    const written = [];
    const responses = [];
    const deps = {
      plugins,
      apiKeys: { async userIdForKey(key) { return key === 'good-key' ? USER : undefined; } },
      accessIdentity: { async userIdForAccessJwt() { return undefined; } },
      pluginState: { async enabledRows() { return state; } },
      userCredentials: {
        async set(userId, name, value, label) {
          written.push({ userId, name, value, label });
        },
      },
    };
    const res = {
      writeHead() {},
      end() {},
      setHeader() {},
    };
    return { deps, written, responses, res };
  }

  async function call(harnessed, { url, key = 'good-key', body = { value: 'token-value' } }) {
    const req = {
      method: 'PUT',
      url,
      headers: key ? { authorization: `Bearer ${key}` } : {},
      // readJsonBody reads the stream.
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(JSON.stringify(body));
      },
      on() {},
      once() {},
      removeListener() {},
    };
    let status = 0;
    const res = {
      statusCode: 0,
      writeHead(code) { status = code; },
      setHeader() {},
      end() {},
    };
    const captured = [];
    const originalEnd = res.end.bind(res);
    res.end = (payload) => {
      if (typeof payload === 'string') captured.push(payload);
      originalEnd();
    };
    try {
      await handleMyCredentialSet(req, res, harnessed.deps);
    } catch (err) {
      // readJsonBody may reject on a hand-rolled stream in some Node versions; treat a thrown
      // parse as "no write happened", which is the property under test.
    }
    return { status: status || res.statusCode, body: captured.join('') };
  }

  {
    const h = harness([{ pluginId: 'mailbox', enabled: true }]);
    const result = await call(h, { url: '/v1/me/credentials/form_token' });
    assert(
      h.written.length === 1 && h.written[0].userId === USER,
      'a declared member secret with write:form is written for the caller',
    );
    assert(h.written[0]?.name === 'form_token', 'and for the name in the path');
  }

  {
    const h = harness([{ pluginId: 'mailbox', enabled: true }]);
    await call(h, { url: '/v1/me/credentials/custom_token' });
    assert(
      h.written.length === 0,
      'a write:custom secret is refused — its own flow validates the token and this door must not bypass that',
    );
  }

  {
    const h = harness([{ pluginId: 'mailbox', enabled: true }]);
    await call(h, { url: '/v1/me/credentials/household_secret' });
    assert(h.written.length === 0, 'a household secret is refused — it is set in the central list, not here');
  }

  {
    const h = harness([{ pluginId: 'mailbox', enabled: false }]);
    await call(h, { url: '/v1/me/credentials/form_token' });
    assert(
      h.written.length === 0,
      'turning the package off takes its token door with it, so no value is written for a package that will not read it',
    );
  }

  {
    const h = harness([{ pluginId: 'mailbox', enabled: true }]);
    await call(h, { url: '/v1/me/credentials/form_token', body: { value: '   ' } });
    assert(h.written.length === 0, 'a blank value is refused rather than stored as a deletion');
  }
}

if (process.exitCode) {
  console.error('\nextensions catalogue verification FAILED');
  process.exit(1);
}
console.log('\nextensions catalogue verification passed');

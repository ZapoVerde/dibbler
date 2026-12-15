// Proves the GitHub plugin end to end through info/registerTools (the real loader contract) and
// the real io/github.ts client with only global fetch stubbed — same approach as plugins/web's
// verify-web-search.mjs. No Postgres is involved: each tool reads the caller's token and write
// switch from the DbSession it is handed, so a one-method fake session is the boundary. The fake
// never sits inside the module under test.

import { info, registerTools } from '../dist/index.js';
import { createGithubClient } from '@dibbler/orchestrator/github';
import { createToolRegistry } from '@dibbler/orchestrator/tool-registry';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

/**
 * The package's secret capability, as the loader would build it: only declared names are reachable,
 * and `userCredential` reads through the caller's session. That is the whole dependency the GitHub
 * tools have on secrets now — they hold no cipher, so this fake cannot hand them a decrypt function
 * even if a future edit tried to reach for one.
 */
const fakeSecrets = {
  async resolve(name) {
    throw new Error(`github declares no household credential, but something resolved "${name}"`);
  },
  async userCredential(db, name) {
    if (name !== 'github_token') throw new Error(`undeclared per-member credential "${name}"`);
    const rows = await db.query('select ciphertext from user_credentials where name = $1', [name]);
    // The host's reader decrypts with the field cipher before this returns, so the fake does the same
    // rather than handing the tools the stored form: a fake that skipped it would hide a real bug in
    // the one thing this suite exists to prove — that the token reaches GitHub as a Bearer value.
    return rows[0] ? String(rows[0].ciphertext).replace(/^enc:/, '') : undefined;
  },
  seal: (value) => `enc:${value}`,
  open: (value) => value.replace(/^enc:/, ''),
  declares: (name) => name === 'github_token',
};

function contextWithToken(db, token = 'ghp_test', writeEnabled = false) {
  return {
    userId: 'user-1',
    db: {
      async query(sql, params) {
        if (sql.includes('from user_credentials')) {
          assert(params[0] === 'github_token', 'the token reader asks for the closed github_token name');
          return token ? [{ ciphertext: `enc:${token}` }] : [];
        }
        if (sql.includes('from user_github_settings')) {
          return [{ write_enabled: writeEnabled }];
        }
        throw new Error(`unexpected SQL: ${sql}`);
      },
    },
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    async json() {
      return body;
    },
    async text() {
      return JSON.stringify(body);
    },
  };
}

function emptyResponse(status = 204) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    async json() {
      throw new Error('204 has no body');
    },
    async text() {
      return '';
    },
  };
}

const RAW_ISSUE = {
  number: 7,
  title: 'Crash on login',
  state: 'open',
  html_url: 'https://github.com/octocat/hello-world/issues/7',
  body: 'body',
  created_at: '2026-10-01T00:00:00Z',
  updated_at: '2026-10-02T00:00:00Z',
  comments: 0,
  user: { login: 'octocat' },
  labels: [{ name: 'bug' }, 'help wanted'],
};

// --- registration contract ---
{
  assert(
    info.id === 'github' && /^[a-z0-9_-]+$/.test(info.id),
    'info.id is present and matches the id format pluginLoader.ts requires',
  );

  const tools = await registerTools({ secrets: fakeSecrets });
  const names = tools.map((t) => t.definition.name).sort();
  assert(tools.length === 21, 'registerTools returns five read and sixteen write tools');
  assert(
    JSON.stringify(names) ===
      JSON.stringify([
        'github_add_issue_comment',
        'github_create_branch',
        'github_create_issue',
        'github_create_or_update_file',
        'github_create_pull_request',
        'github_create_release',
        'github_create_repo',
        'github_delete_branch',
        'github_delete_file',
        'github_delete_repo',
        'github_dispatch_workflow',
        'github_get_file',
        'github_get_issue',
        'github_list_commits',
        'github_list_repos',
        'github_merge_pull_request',
        'github_search_issues',
        'github_submit_pull_request_review',
        'github_update_issue',
        'github_update_pull_request',
        'github_update_repo',
      ]),
    'the registered tool set is exactly the read and write surface',
  );

  const registry = createToolRegistry(tools);
  const repoArgs = registry.get('github_list_repos').definition.parameters;
  assert(repoArgs.additionalProperties === false, 'tool schemas reject unknown arguments');
}

// --- no token: actionable failure, never an empty success ---
{
  const tools = await registerTools({ secrets: fakeSecrets });
  const registry = createToolRegistry(tools);
  let message = '';
  try {
    await registry.get('github_list_repos').handler({}, contextWithToken(null, null));
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }
  assert(message.includes('No GitHub token is configured'), 'an unconnected user gets an actionable no-token error');
}

// --- write switch off: refused before any network call ---
{
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error('should not fetch');
  };
  try {
    const tools = await registerTools({ secrets: fakeSecrets });
    const registry = createToolRegistry(tools);
    let message = '';
    try {
      await registry
        .get('github_create_issue')
        .handler({ repo: 'octocat/hello-world', title: 'Cannot write' }, contextWithToken({}));
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    assert(message.includes('GitHub writes are disabled'), 'a write is refused when the user switch is off');
    assert(!called, 'the refusal happens before any GitHub request');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- list repos: request shape, auth header, and mapping ---
{
  const originalFetch = globalThis.fetch;
  let capturedUrl;
  let capturedHeaders;
  globalThis.fetch = async (url, init) => {
    capturedUrl = String(url);
    capturedHeaders = init?.headers ?? {};
    return jsonResponse([
      {
        full_name: 'octocat/hello-world',
        private: true,
        description: 'demo',
        default_branch: 'main',
        html_url: 'https://github.com/octocat/hello-world',
        updated_at: '2026-10-31T00:00:00Z',
        language: 'TypeScript',
      },
    ]);
  };
  try {
    const tools = await registerTools({ secrets: fakeSecrets });
    const registry = createToolRegistry(tools);
    const result = await registry
      .get('github_list_repos')
      .handler({ limit: 999 }, contextWithToken({}, 'ghp_personal'));

    assert(capturedUrl.startsWith('https://api.github.com/user/repos'), 'list_repos calls GET /user/repos');
    assert(capturedUrl.includes('per_page=50'), 'per_page is clamped to 50 even when a caller asks for 999');
    assert(capturedHeaders.authorization === 'Bearer ghp_personal', 'the caller\'s own token is sent as a Bearer header');
    assert(capturedHeaders.accept === 'application/vnd.github+json', 'the versioned GitHub JSON media type is requested');
    assert(result.repos.length === 1 && result.repos[0].fullName === 'octocat/hello-world', 'a repo is mapped to the compact summary shape');
    assert(result.repos[0].private === true && result.repos[0].defaultBranch === 'main', 'private/default branch survive the mapping');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- search issues: repo and state become GitHub qualifiers, not lost filters ---
{
  const originalFetch = globalThis.fetch;
  let capturedUrl;
  globalThis.fetch = async (url) => {
    capturedUrl = String(url);
    return jsonResponse({
      items: [
        {
          number: 7,
          title: 'Crash on login',
          state: 'open',
          html_url: 'https://github.com/octocat/hello-world/issues/7',
          body: 'body',
          created_at: '2026-10-01T00:00:00Z',
          updated_at: '2026-10-02T00:00:00Z',
          comments: 3,
          user: { login: 'octocat' },
          labels: [{ name: 'bug' }, 'help wanted'],
        },
      ],
    });
  };
  try {
    const tools = await registerTools({ secrets: fakeSecrets });
    const result = await createToolRegistry(tools)
      .get('github_search_issues')
      .handler({ query: 'login crash', repo: 'octocat/hello-world', state: 'open' }, contextWithToken({}));

    const query = new URL(capturedUrl).searchParams.get('q');
    assert(query === 'login crash repo:octocat/hello-world state:open', 'repo/state are appended as GitHub search qualifiers');
    assert(result.issues[0].isPullRequest === false, 'a plain issue is not reported as a pull request');
    assert(result.issues[0].labels.join(',') === 'bug,help wanted', 'label objects and bare strings both map to names');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- get file: base64 decoded for a normal file, metadata only for an oversized one ---
{
  const originalFetch = globalThis.fetch;
  let response = {
    type: 'file',
    path: 'src/index.ts',
    sha: 'blob-sha',
    html_url: 'https://github.com/octocat/hello-world/blob/main/src/index.ts',
    size: 11,
    encoding: 'base64',
    content: Buffer.from('hello world').toString('base64'),
  };
  globalThis.fetch = async () => jsonResponse(response);
  try {
    const tools = await registerTools({ secrets: fakeSecrets });
    const registry = createToolRegistry(tools);
    const normal = await registry.get('github_get_file').handler(
      { repo: 'octocat/hello-world', path: 'src/index.ts' },
      contextWithToken({}),
    );
    assert(normal.file.content === 'hello world' && normal.file.truncated === false, 'a normal text file is base64-decoded');
    assert(normal.file.sha === 'blob-sha', 'the blob sha is surfaced so a later update can pin it');

    response = { ...response, size: 200_000 };
    const huge = await registry.get('github_get_file').handler(
      { repo: 'octocat/hello-world', path: 'src/index.ts' },
      contextWithToken({}),
    );
    assert(huge.file.content === null && huge.file.truncated === true, 'an oversized file returns metadata only');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- client errors surface GitHub's message, not a bare status ---
{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 401,
    statusText: 'Unauthorized',
    async text() {
      return JSON.stringify({ message: 'Bad credentials' });
    },
  });
  try {
    let message = '';
    try {
      await createGithubClient({ token: 'bad' }).getAuthenticatedUser();
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    assert(message.includes('401') && message.includes('Bad credentials'), 'GitHub\'s own error message is surfaced');
    assert(message.includes('invalid or expired'), 'a 401 gets an actionable explanation');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- invalid arguments are rejected before any network call ---
{
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error('should not fetch');
  };
  try {
    const tools = await registerTools({ secrets: fakeSecrets });
    const registry = createToolRegistry(tools);
    let threw = false;
    try {
      await registry.get('github_get_issue').handler({ repo: 'not-a-repo', number: 1 }, contextWithToken({}));
    } catch {
      threw = true;
    }
    assert(threw && !called, 'a malformed repo is rejected before reaching GitHub');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- create issue: POST with the caller's token and exact body, mapped from the response ---
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body });
    return jsonResponse(RAW_ISSUE, 201);
  };
  try {
    const tools = await registerTools({ secrets: fakeSecrets });
    const result = await createToolRegistry(tools)
      .get('github_create_issue')
      .handler(
        { repo: 'octocat/hello-world', title: 'Crash on login', body: 'details', labels: ['bug'] },
        contextWithToken({}, 'ghp_personal', true),
      );

    assert(calls.length === 1, 'create_issue does not need a second read after the create');
    assert(calls[0].method === 'POST' && calls[0].url.endsWith('/repos/octocat/hello-world/issues'), 'create_issue POSTs to the issues endpoint');
    const sent = JSON.parse(calls[0].body);
    assert(sent.title === 'Crash on login' && sent.body === 'details' && sent.labels[0] === 'bug', 'the issue fields reach the request body');
    assert(result.issue.number === 7 && result.issue.title === 'Crash on login', 'the created issue is mapped from the response');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- update issue: PATCH, mapped from the response ---
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body });
    return jsonResponse({ ...RAW_ISSUE, state: 'closed' });
  };
  try {
    const tools = await registerTools({ secrets: fakeSecrets });
    const result = await createToolRegistry(tools)
      .get('github_update_issue')
      .handler(
        { repo: 'octocat/hello-world', number: 7, state: 'closed', labels: [] },
        contextWithToken({}, 'ghp_personal', true),
      );

    assert(calls.length === 1, 'update_issue does not need a second read after the patch');
    assert(calls[0].method === 'PATCH' && calls[0].url.endsWith('/issues/7'), 'update_issue PATCHes the issue');
    const sent = JSON.parse(calls[0].body);
    assert(sent.state === 'closed' && Array.isArray(sent.labels) && sent.labels.length === 0, 'state and an explicit empty label set are sent');
    assert(result.issue.state === 'closed', 'the updated issue is mapped from the response');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- comment: POST with the body ---
{
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), method: init?.method, body: JSON.parse(init?.body) };
    return jsonResponse({
      html_url: 'https://github.com/octocat/hello-world/issues/7#issuecomment-1',
      body: 'thanks',
      created_at: '2026-11-05T00:00:00Z',
      user: { login: 'octocat' },
    }, 201);
  };
  try {
    const tools = await registerTools({ secrets: fakeSecrets });
    const result = await createToolRegistry(tools)
      .get('github_add_issue_comment')
      .handler({ repo: 'octocat/hello-world', number: 7, body: 'thanks' }, contextWithToken({}, 'ghp_personal', true));

    assert(captured.method === 'POST' && captured.url.endsWith('/issues/7/comments'), 'add_issue_comment POSTs to the comments endpoint');
    assert(captured.body.body === 'thanks', 'the comment body is sent');
    assert(result.comment.htmlUrl.includes('#issuecomment-1'), 'the created comment URL is returned');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- merge: PUT, with the chosen method and pinned sha ---
{
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), method: init?.method, body: JSON.parse(init?.body) };
    return jsonResponse({ merged: true, message: 'Pull Request successfully merged', sha: 'merge-sha' });
  };
  try {
    const tools = await registerTools({ secrets: fakeSecrets });
    const result = await createToolRegistry(tools)
      .get('github_merge_pull_request')
      .handler(
        { repo: 'octocat/hello-world', number: 7, merge_method: 'squash', sha: 'head-sha' },
        contextWithToken({}, 'ghp_personal', true),
      );

    assert(captured.method === 'PUT' && captured.url.endsWith('/pulls/7/merge'), 'merge_pull_request PUTs to the merge endpoint');
    assert(captured.body.merge_method === 'squash' && captured.body.sha === 'head-sha', 'merge method and pinned sha are sent');
    assert(result.merge.merged === true && result.merge.sha === 'merge-sha', 'the merge result is returned');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- write file: a 404 on the current blob means create, then base64 PUT ---
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(init.body) : undefined });
    if (init?.method === 'GET') {
      return {
        ok: false,
        status: 404,
        statusText: 'Not Found',
        async text() {
          return JSON.stringify({ message: 'Not Found' });
        },
      };
    }
    return jsonResponse({
      content: { path: 'notes.md', sha: 'new-blob-sha', html_url: 'https://github.com/octocat/hello-world/blob/main/notes.md' },
      commit: { sha: 'commit-sha' },
    }, 201);
  };
  try {
    const tools = await registerTools({ secrets: fakeSecrets });
    const result = await createToolRegistry(tools)
      .get('github_create_or_update_file')
      .handler(
        { repo: 'octocat/hello-world', path: 'notes.md', content: '# hello', message: 'Add notes' },
        contextWithToken({}, 'ghp_personal', true),
      );

    assert(calls[0].method === 'GET', 'a file update resolves the current blob sha first');
    assert(calls[1].method === 'PUT' && calls[1].url.endsWith('/contents/notes.md'), 'the write PUTs the contents endpoint');
    assert(calls[1].body.content === Buffer.from('# hello').toString('base64'), 'file content is base64-encoded');
    assert(calls[1].body.message === 'Add notes' && calls[1].body.sha === undefined, 'a missing blob sha is omitted rather than sent as null');
    assert(result.file.commitSha === 'commit-sha' && result.file.contentSha === 'new-blob-sha', 'the commit and blob shas are returned');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- dispatch: a 204 is success with no body ---
{
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), method: init?.method, body: JSON.parse(init?.body) };
    return emptyResponse(204);
  };
  try {
    const tools = await registerTools({ secrets: fakeSecrets });
    const result = await createToolRegistry(tools)
      .get('github_dispatch_workflow')
      .handler(
        { repo: 'octocat/hello-world', workflow_id: 'ci.yml', ref: 'main', inputs: { release: 'true' } },
        contextWithToken({}, 'ghp_personal', true),
      );

    assert(captured.method === 'POST' && captured.url.endsWith('/actions/workflows/ci.yml/dispatches'), 'dispatch POSTs to the workflow dispatch endpoint');
    assert(captured.body.ref === 'main' && captured.body.inputs.release === 'true', 'ref and inputs are sent');
    assert(result.dispatched === true, 'a 204 dispatch is reported as accepted');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- delete repo: DELETE, and a 204 is success ---
{
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), method: init?.method };
    return emptyResponse(204);
  };
  try {
    const tools = await registerTools({ secrets: fakeSecrets });
    const result = await createToolRegistry(tools)
      .get('github_delete_repo')
      .handler({ repo: 'octocat/hello-world' }, contextWithToken({}, 'ghp_personal', true));

    assert(captured.method === 'DELETE' && captured.url.endsWith('/repos/octocat/hello-world'), 'delete_repo DELETEs the repository');
    assert(result.deleted === true, 'a 204 delete is reported as done');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- a mutation is never retried: one thrown fetch, no duplicate side effect ---
{
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new TypeError('fetch failed');
  };
  try {
    const tools = await registerTools({ secrets: fakeSecrets });
    let message = '';
    try {
      await createToolRegistry(tools)
        .get('github_create_issue')
        .handler({ repo: 'octocat/hello-world', title: 'Once' }, contextWithToken({}, 'ghp_personal', true));
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    assert(calls === 1, 'a failed mutation is attempted exactly once');
    assert(message.includes('may or may not have been applied'), 'a lost response is reported as an unknown outcome');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// Proves the lazy tool surface: a chat turn starts from the everyday set, list_tools is an index,
// load_tools grows the manifest for the next round, and neither can escape a chat's allow-list.
//
// This is the unit-level contract; verify-loop.mjs still proves the ordinary dispatch path, and
// verify-server.mjs proves the real plugin registry loads. The loop case at the bottom is the one
// that would catch a regression to "manifest captured once at turn start", which is the whole
// point of the feature.

import assert from 'node:assert/strict';
import { createStubLlmProvider } from '../dist/io/llm/stub.js';
import { createPostgresClient } from '../dist/io/postgres.js';
import { runTurn } from '../dist/orchestrator/loop.js';
import { createToolRegistry, filterToolRegistry } from '../dist/orchestrator/toolRegistry.js';
import {
  LIST_TOOLS_NAME,
  LOAD_TOOLS_NAME,
  createTurnToolRegistry,
} from '../dist/orchestrator/toolDiscovery.js';
import { buildToolCapabilityNote } from '../dist/orchestrator/toolCapabilities.js';
import { DEFAULT_TOOL_NAMES } from '../dist/orchestrator/defaultToolSet.js';

const noteDomain = { id: 'notes', name: 'Notes', description: 'Freeform notes: create, read, edit.' };
const githubDomain = {
  id: 'github',
  name: 'GitHub',
  description: 'Repositories, issues and pull requests for the connected account.',
};
const ircDomain = { id: 'irc', name: 'IRC', description: 'Channel file search and downloads.' };

function makeTool(name, description, domain, options = {}) {
  return {
    definition: { name, description, parameters: { type: 'object', properties: {} } },
    handler: options.handler ?? (async () => ({ ok: true })),
    ...(domain ? { domain } : {}),
    ...(options.hidden ? { hidden: true } : {}),
  };
}

const registry = createToolRegistry(
  [
    makeTool('note_read', 'Read a note.', noteDomain),
    makeTool('note_write', 'Create or update a note.', noteDomain),
    makeTool('github_create_issue', 'Open a GitHub issue.', githubDomain),
    makeTool('github_list_repos', 'List GitHub repositories.', githubDomain),
    makeTool('core_tool', 'A tool with no domain, so it lands in Core.'),
    makeTool('hidden_tool', 'A UI-only tool that is never offered.', ircDomain, { hidden: true }),
  ],
  { defaultToolNames: ['note_read'] },
);

// --- the full registry is unchanged for OpenAPI/direct invocation ---
assert.equal(registry.definitions().length, 5, 'definitions() omits the hidden tool');
assert.ok(registry.get('hidden_tool'), 'a hidden tool still resolves by name for POST /v1/tools/:name');
assert.equal(registry.catalog().length, 5, 'catalog() omits the hidden tool');
assert.equal(
  registry.catalog().find((entry) => entry.name === 'core_tool')?.domain.id,
  'core',
  'a tool with no domain gets the Core fallback',
);

// --- a turn starts from defaults, not the whole registry ---
const turn = createTurnToolRegistry(registry);
assert.deepEqual(
  turn.definitions().map((definition) => definition.name).sort(),
  [LIST_TOOLS_NAME, LOAD_TOOLS_NAME, 'note_read'].sort(),
  'the initial manifest is the everyday set plus the two discovery tools',
);
assert.equal(turn.get('note_read')?.definition.name, 'note_read', 'a default tool resolves');
assert.equal(turn.get('github_create_issue'), undefined, 'an unloaded tool does not resolve');
assert.equal(turn.get('hidden_tool'), undefined, 'a hidden tool is never in a turn');

// --- list_tools is an index, not a schema dump ---
const listTools = turn.get(LIST_TOOLS_NAME);
assert.ok(listTools, 'list_tools is offered while something is unloaded');
const domains = await listTools.handler({}, {});
assert.equal(domains.domains.length, 3, 'list_tools() lists domains, not every tool');
assert.deepEqual(
  domains.domains.map((group) => [group.domain.id, group.loaded, group.total]).sort(),
  [['github', 0, 2], ['notes', 1, 2], ['core', 0, 1]].sort(),
  'domain summaries carry loaded/total counts',
);

const githubIndex = await listTools.handler({ domain: 'github' }, {});
assert.deepEqual(
  githubIndex.tools.map((tool) => tool.name).sort(),
  ['github_create_issue', 'github_list_repos'],
  'list_tools(domain) returns that domain\'s names and descriptions',
);
assert.ok(
  !JSON.stringify(githubIndex).includes('"parameters"'),
  'list_tools never returns the full schema',
);
assert.ok(
  (await listTools.handler({ query: 'pull request' }, {})).tools.length >= 0,
  'a query is accepted even when it matches nothing',
);
assert.ok(
  (await listTools.handler({ query: 'issue' }, {})).tools.some((tool) => tool.name === 'github_create_issue'),
  'a query matches names and descriptions',
);

// --- load_tools grows the next round's manifest; unknown/hidden names are reported ---
const loadTools = turn.get(LOAD_TOOLS_NAME);
assert.ok(loadTools, 'load_tools is offered while something is unloaded');
const loaded = await loadTools.handler(
  { names: ['github_create_issue', 'not_a_tool', 'hidden_tool'] },
  {},
);
assert.deepEqual(loaded.loaded, ['github_create_issue'], 'load_tools activates a known name');
assert.deepEqual(loaded.unavailable.sort(), ['hidden_tool', 'not_a_tool'].sort(), 'unknown and hidden names are unavailable');
assert.ok(
  turn.definitions().some((definition) => definition.name === 'github_create_issue'),
  'the loaded schema appears in the next definitions() call',
);
assert.ok(turn.get('github_create_issue'), 'the loaded tool now resolves');

const domainLoad = await loadTools.handler({ domain: 'github' }, {});
assert.deepEqual(domainLoad.already_loaded, ['github_create_issue'], 'a domain load reports already-loaded tools');
assert.deepEqual(domainLoad.loaded, ['github_list_repos'], 'a domain load activates the rest of the domain');

// --- all loaded: meta-tools disappear, no discovery remains ---
const allTurn = createTurnToolRegistry(registry, [
  'note_read',
  'note_write',
  'github_create_issue',
  'github_list_repos',
  'core_tool',
]);
assert.ok(
  !allTurn.definitions().some((definition) => definition.name === LIST_TOOLS_NAME),
  'list_tools is not offered when every allowed tool is loaded',
);
assert.equal(allTurn.get(LOAD_TOOLS_NAME), undefined, 'load_tools is not offered when every allowed tool is loaded');

// --- an explicit allow-list is a hard ceiling ---
const allowed = filterToolRegistry(registry, ['note_read', 'note_write']);
const bounded = createTurnToolRegistry(allowed, ['note_read']);
assert.ok(bounded.catalog().every((entry) => entry.domain.id === 'notes'), 'filtered catalog contains only allowed tools');
const boundedLoad = bounded.get(LOAD_TOOLS_NAME);
assert.ok(boundedLoad, 'discovery is offered inside the allow-list');
const boundedResult = await boundedLoad.handler(
  { names: ['note_write', 'github_create_issue'] },
  {},
);
assert.deepEqual(boundedResult.loaded, ['note_write'], 'load_tools can activate an allowed tool');
assert.deepEqual(boundedResult.unavailable, ['github_create_issue'], 'load_tools cannot escape the allow-list');

const noTools = createTurnToolRegistry(filterToolRegistry(registry, []), []);
assert.equal(noTools.definitions().length, 0, 'an empty allow-list yields no tools at all');
assert.equal(noTools.get(LOAD_TOOLS_NAME), undefined, 'an empty allow-list offers no discovery meta-tools');
assert.deepEqual(noTools.catalog(), [], 'an empty allow-list has an empty catalog');

// --- the capability note is generated from the live catalog ---
const beforeLoad = buildToolCapabilityNote(createTurnToolRegistry(registry).catalog());
assert.ok(beforeLoad.includes('Notes'), 'the note names the loaded domain');
assert.ok(beforeLoad.includes('GitHub'), 'the note lists an unloaded domain');
assert.ok(beforeLoad.includes('NOT loaded'), 'the note distinguishes on-demand domains');
assert.ok(beforeLoad.includes('More actions are available'), 'a partly-loaded domain gets a compact "more" line');
assert.ok(beforeLoad.includes('list_tools') && beforeLoad.includes('load_tools'), 'the note explains discovery');
assert.ok(beforeLoad.includes('Repositories, issues'), 'the note carries a fully-unloaded domain summary');

const afterLoad = buildToolCapabilityNote(allTurn.catalog());
assert.ok(afterLoad.includes('All installed capability domains are loaded'), 'fully-loaded turns get no discovery instructions');
assert.ok(!afterLoad.includes('NOT loaded'), 'a fully-loaded turn does not claim anything is unloaded');
assert.equal(buildToolCapabilityNote([]), '', 'no tools means no capability note');

// --- DEFAULT_TOOL_NAMES is a sane, unique list ---
assert.ok(DEFAULT_TOOL_NAMES.length > 0, 'the everyday set is non-empty');
assert.equal(new Set(DEFAULT_TOOL_NAMES).size, DEFAULT_TOOL_NAMES.length, 'the everyday set has no duplicates');
assert.ok(DEFAULT_TOOL_NAMES.includes('create_note'), 'the everyday set includes the obvious core tool');

// A capability the model is never told about is a capability it will tell the person it does not
// have. Two halves of that: the everyday set must carry the common edit, and the domain's summary —
// the sentence the system prompt shows — must name the rarer ones so discovery can find them.
assert.ok(
  DEFAULT_TOOL_NAMES.includes('update_recipe'),
  'editing a recipe conversationally is in the everyday set: "use fennel instead" is an ordinary request',
);
assert.ok(
  !DEFAULT_TOOL_NAMES.includes('branch_recipe_version') && !DEFAULT_TOOL_NAMES.includes('fork_recipe'),
  'while branching and copying stay behind discovery, so their schemas are not paid for on every round',
);

// --- loop integration: load_tools in round 0 is visible to round 1 ---
function createFakePool() {
  return {
    async connect() {
      return {
        async query(sql) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) return { rows: [] };
          if (sql.includes('app_current_user_id()')) return { rows: [{ app_current_user_id: '11111111-1111-1111-1111-111111111111' }] };
          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

{
  let githubCalls = 0;
  const loopRegistry = createToolRegistry(
    [
      makeTool('note_read', 'Read a note.', noteDomain),
      makeTool('github_create_issue', 'Open a GitHub issue.', githubDomain, {
        handler: async () => {
          githubCalls++;
          return { created: true };
        },
      }),
    ],
    { defaultToolNames: ['note_read'] },
  );
  const tools = createTurnToolRegistry(loopRegistry);
  const scripted = createStubLlmProvider([
    {
      message: { role: 'assistant', content: '' },
      toolCalls: [{ id: 'c1', name: LOAD_TOOLS_NAME, arguments: { names: ['github_create_issue'] } }],
    },
    {
      message: { role: 'assistant', content: '' },
      toolCalls: [{ id: 'c2', name: 'github_create_issue', arguments: {} }],
    },
    { message: { role: 'assistant', content: 'opened it' }, toolCalls: [] },
  ]);
  const seen = [];
  const llm = {
    name: 'recording-stub',
    async complete(messages, definitions, options) {
      seen.push(definitions.map((definition) => definition.name));
      return scripted.complete(messages, definitions, options);
    },
  };

  const result = await runTurn({
    userId: '11111111-1111-1111-1111-111111111111',
    taskId: 'tool-discovery-loop',
    messages: [{ role: 'user', content: 'open an issue' }],
    llm,
    db: createPostgresClient(createFakePool()),
    tools,
  });

  assert.equal(result.content, 'opened it', 'the loop still returns the final reply');
  assert.ok(seen[0].includes(LOAD_TOOLS_NAME), 'round 0 offers load_tools');
  assert.ok(!seen[0].includes('github_create_issue'), 'round 0 does not offer the unloaded schema');
  assert.ok(seen[1].includes('github_create_issue'), 'round 1 offers the tool load_tools activated');
  assert.equal(githubCalls, 1, 'the loaded tool actually ran');
}

console.log('verify-tool-discovery: all checks passed');

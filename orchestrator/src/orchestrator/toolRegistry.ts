/**
 * @file orchestrator/src/orchestrator/toolRegistry.ts
 * @stamp 2026-11-07
 * @architectural-role Stateful Owner — the one place registered tools live
 * @description
 * Plugins register a ToolDefinition (what the LLM sees) paired with a ToolHandler (what
 * actually runs). The registry itself does no reasoning about which tool to call — that
 * decision belongs to the LLM alone, per principles.md §2 — it only looks handlers up by
 * the name the LLM chose. A tool may optionally also declare focusHint (Canvas) and displayHint
 * (tool-produced Markdown) — the registry doesn't act on either, just carries them alongside
 * definition/handler for loop.ts to read.
 *
 * `catalog()` is the discovery surface: every non-hidden tool, its domain, and whether it belongs
 * to the everyday default set (defaultToolSet.ts). The chat path wraps a registry in
 * toolDiscovery.ts's createTurnToolRegistry, which starts from the defaults and lets the model
 * load more by name for the rest of the turn. `definitions()` deliberately still returns every
 * non-hidden tool — it is the full surface the OpenAPI spec and POST /v1/tools/:name use, and the
 * turn wrapper is what narrows it for chat.
 *
 * `hidden` is for a tool that is a real, authenticated endpoint but not a capability the model
 * should be offered: the IRC Downloads tab's retry is the first case. A hidden tool is still
 * resolvable by `get()` (so POST /v1/tools/:name and the page work unchanged), but `definitions()`
 * and `catalog()` omit it — which removes it from the LLM manifest, the OpenAPI spec, the chat
 * tool picker and the discovery catalog in one place rather than four.
 *
 * `domain` is presentation metadata: the plugin's own `info` (pluginLoader.ts attaches it) or a
 * core group. It never affects dispatch — only how the capability note and list_tools group tools.
 *
 * @api-declaration
 * createToolRegistry(tools, options?) — .definitions() for the full non-hidden surface, .get(name)
 *   to resolve a tool call, .catalog() for discovery metadata (domain + defaultEnabled)
 * filterToolRegistry(registry, allowed) — a view of an existing registry restricted to the named
 *   tools (a chat session's tool allow-list, io/chatSessions.ts); wraps rather than reconstructs,
 *   since RegisteredTool[] can't be enumerated back out of a ToolRegistry, and clamps activate()
 *   so a turn can never load its way past the allow-list
 *
 * @contract
 *   assertions:
 *     purity:          impure (owns the tools map)
 *     state_ownership: [the name -> RegisteredTool map]
 *     external_io:     []
 */

import type { DbSession } from '../io/postgres.js';
import type { ToolDefinition } from '../io/llm/types.js';
import { DEFAULT_TOOL_NAMES } from './defaultToolSet.js';

export interface ToolHandlerContext {
  userId: string;
  db: DbSession;
  /** The persisted chat this tool call belongs to, when the turn has one. Undefined for a
   *  stateless turn (Open WebUI) and for an external OpenAPI invocation, where no chat is implied.
   *  A package that needs the current conversation reads it with
   *  `readRecentChatMessages(ctx.db, ctx.chatId, limit)`; it should not guess a chat from the
   *  newest row. */
  chatId?: string;
}

export type ToolHandler = (args: unknown, ctx: ToolHandlerContext) => Promise<unknown>;

/** Where a tool came from, for grouping only. The plugin's `info` supplies id/name/description. */
export interface ToolDomain {
  id: string;
  name: string;
  description: string;
  /** Optional model-facing one-liner for the capability note, when `description` is written for
   *  developers rather than for a conversation. Falls back to `description`. */
  capabilitySummary?: string;
}

/** One non-hidden tool as discovery sees it. `loaded` is added by the turn wrapper. */
export interface ToolCatalogEntry {
  name: string;
  description: string;
  domain: ToolDomain;
  defaultEnabled: boolean;
}

export interface RegisteredTool {
  definition: ToolDefinition;
  handler: ToolHandler;
  /** Given this tool's own result, returns an id worth surfacing as the chat's focused document
   *  (e.g. a note id) — Canvas (orchestrator/src/orchestrator/loop.ts's runTurn) relays whatever
   *  this returns without interpreting it; only the tool itself knows what "canvas-worthy" means
   *  for its own domain. */
  focusHint?: (result: unknown) => string | null;
  /** Given this tool's own result, returns Markdown the answer should carry (a chart fence, an
   *  image link) — loop.ts appends it when the model's reply did not already include it. This is
   *  a display concern, not reasoning: a tool that produced an artifact knows how to reference it,
   *  and a model should not have to retype a spec it already received. */
  displayHint?: (result: unknown) => string | null;
  /** Keep this tool out of the model's manifest (definitions()/catalog(), and therefore the
   *  OpenAPI spec, the chat tool picker and discovery) while leaving it invocable by name through
   *  get(). For a UI-owned action that happens to be implemented as a tool — the IRC Downloads
   *  tab's retry. */
  hidden?: boolean;
  /** Grouping metadata. The plugin loader sets it from the plugin's own `info`; core tools set
   *  their own group. A tool with none lands in a generic "Core" domain. */
  domain?: ToolDomain;
}

export interface ToolRegistry {
  definitions(): ToolDefinition[];
  get(name: string): RegisteredTool | undefined;
  /** Every non-hidden tool with discovery metadata. Hidden tools never appear here. */
  catalog(): ToolCatalogEntry[];
  /** Present only on a turn-scoped registry (toolDiscovery.ts). Adds names to the active set and
   *  returns the ones that actually became active. A plain registry has no active subset. */
  activate?(names: string[]): string[];
}

export interface CreateToolRegistryOptions {
  /** Which catalog entries report defaultEnabled. Defaults to DEFAULT_TOOL_NAMES; verification
   *  fixtures pass their own so a fake tool doesn't have to be in the real everyday list. */
  defaultToolNames?: readonly string[];
}

const CORE_DOMAIN: ToolDomain = {
  id: 'core',
  name: 'Core',
  description: 'Orchestrator-native tools.',
};

export function createToolRegistry(
  tools: RegisteredTool[],
  options: CreateToolRegistryOptions = {},
): ToolRegistry {
  const byName = new Map(tools.map((t) => [t.definition.name, t]));
  const defaultNames = new Set(options.defaultToolNames ?? DEFAULT_TOOL_NAMES);
  const catalog: ToolCatalogEntry[] = tools
    .filter((t) => !t.hidden)
    .map((t) => ({
      name: t.definition.name,
      description: t.definition.description,
      domain: t.domain ?? CORE_DOMAIN,
      defaultEnabled: defaultNames.has(t.definition.name),
    }));

  return {
    definitions: () => tools.filter((t) => !t.hidden).map((t) => t.definition),
    get: (name: string) => byName.get(name),
    catalog: () => catalog,
  };
}

export function filterToolRegistry(registry: ToolRegistry, allowed: string[]): ToolRegistry {
  const allowedNames = new Set(allowed);
  const filtered: ToolRegistry = {
    definitions: () => registry.definitions().filter((d) => allowedNames.has(d.name)),
    get: (name: string) => (allowedNames.has(name) ? registry.get(name) : undefined),
    catalog: () => registry.catalog().filter((entry) => allowedNames.has(entry.name)),
  };
  if (registry.activate) {
    filtered.activate = (names: string[]) =>
      registry.activate!(names.filter((name) => allowedNames.has(name)));
  }
  return filtered;
}

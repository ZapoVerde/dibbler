/**
 * @file orchestrator/src/orchestrator/defaultToolSet.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the everyday tool set a chat starts with
 * @description
 * Every chat turn used to offer every registered tool. With ~130 tools that is ~80 KB of JSON
 * Schema on every provider round, most of it irrelevant to the message in front of the model.
 * The turn now starts from this smaller set; everything else is discoverable through list_tools
 * and loadable through load_tools (orchestrator/toolDiscovery.ts).
 *
 * Deliberately a plain list rather than a per-plugin flag: the boundary is about conversation
 * frequency, not ownership. A plugin can have a tool here (notes' create_note) and others behind
 * discovery (notes' delete_note). A name that is not registered is ignored, which is what makes
 * this safe for optional plugins — web_search simply is not there until a Brave key exists.
 *
 * Tune this list from real usage, not intuition: the names in it are the tools paid for on every
 * round of every chat. The obvious candidates to move out are the write-side variants (create_
 * vs update_/delete_) once telemetry shows they are rarely used conversationally.
 *
 * get_recipes is here for a concrete reason rather than by symmetry with get_recipe: planning a
 * week starts from "what can we cook", and without the list in the default set the model's first
 * move is a list_tools/load_tools detour before it can answer at all. It is also the only way to
 * filter by tag or to see serving counts, so its absence made the obvious request the slow one.
 *
 * update_recipe earns its place for the same kind of reason: "use fennel instead of star anise" is an
 * ordinary thing to say to a chat, and it was the one common recipe request with no tool in hand. It
 * is also what mints a version now, so the alternative — read the recipe, then discover an editing
 * tool — made the most common edit the slowest path. Its siblings stay behind discovery: branch,
 * copy, promote and the batch tools are real but rarer, and each schema here is paid for on every
 * round of every chat.
 *
 * @api-declaration
 * DEFAULT_TOOL_NAMES — the tool names a turn starts with, before any list_tools/load_tools call
 *
 * @contract
 *   assertions:
 *     purity:          pure (a constant)
 *     state_ownership: []
 *     external_io:     []
 */

export const DEFAULT_TOOL_NAMES: readonly string[] = [
  // Notes
  'create_note',
  'get_notes',
  'get_note',
  'update_note',
  // Lists and the shopping list
  'get_lists',
  'get_shopping_list',
  'get_list_items',
  'add_list_item',
  'complete_list_item',
  // Calendar
  'get_calendar_schedule',
  'create_calendar_event',
  // Timers, alarms and routines
  'schedule_routine',
  'list_temporal_state',
  'cancel_timer',
  // Recipes and meal planning
  'get_recipes',
  'get_recipe',
  'update_recipe',
  'get_meal_plan',
  'add_meal_plan_entry',
  // Documents
  'search_documents',
  'get_document',
  'save_document',
  // General lookups and household memory
  'web_search',
  'read_url',
  'deep_research',
  'get_weather',
  'recall_chat_history',
  // Exact arithmetic, rather than the model guessing
  'calculate',
  'date_math',
] as const;

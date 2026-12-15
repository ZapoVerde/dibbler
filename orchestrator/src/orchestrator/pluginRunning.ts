/**
 * @stamp 2026-11-12
 * @file orchestrator/src/orchestrator/pluginRunning.ts
 * @architectural-role Pure Function — "is this package running?", by the loader's own rule
 * @description
 * Three places need to answer this and they must not disagree: the Extensions tab (does this entry
 * say "on"?), the member-credential write (is this token door open?), and the menu catalogue (does
 * this view exist?). The rule is the one `resolveDisabled` applies at boot:
 *
 *   - a package that **failed to load** is not running, whatever the state row says
 *   - a package with **no checkbox** is core by intent and is never disabled
 *   - otherwise the explicit `plugin_state` row wins, falling back to `enabledByDefault`
 *
 * It lives in `orchestrator/` rather than in any one of those readers because the second and third
 * clauses were previously written out per call site, and a new reader silently getting one of them
 * wrong is exactly the class of bug this programme exists to remove.
 *
 * @api-declaration
 * isRunning(plugin, decided) — true when the package's code is live in this process
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export interface RunnabilityInput {
  info: { id: string; checkbox?: boolean; enabledByDefault?: boolean };
  error?: string;
}

export function isRunning(
  plugin: RunnabilityInput,
  decided: ReadonlyMap<string, boolean>,
): boolean {
  // A package the loader refused is not running, whatever a state row claims. The menu's contract
  // already says this ("what is running, not what was intended"); sharing the rule keeps the
  // Extensions tab and the token door saying the same thing.
  if (plugin.error !== undefined) return false;
  // No checkbox means core by intent: `resolveDisabled` never disables it, so neither does this.
  if (plugin.info.checkbox !== true) return true;
  const state = decided.get(plugin.info.id);
  return state === undefined ? plugin.info.enabledByDefault === true : state;
}

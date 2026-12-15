/**
 * @file plugins/weather/src/index.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * The full plugin contract, and the smallest possible example of it: `info` with the modularity
 * metadata, `registerTools`, and no background jobs. `get_weather` is purely a per-call tool, and
 * registration is unconditional — Open-Meteo needs no API key, so there is no credential to resolve
 * and no best-effort "no key, no tool" path.
 *
 * This package is the reference shape for a new add-on: one tool, no tables, no jobs, opted into a
 * checkbox, default-off. Anything a new package needs beyond this (settings, credentials, a poll
 * loop, a table) it should add one clause at a time, and docs/modularity.md §6 is the list of what
 * each clause costs.
 *
 * @api-declaration
 * info — plugin identity: checkbox, version, syncOnEnable 'none' (the default, stated for contrast
 *   with lists), surfaces.tools
 * registerTools(_deps) — returns [get_weather]
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs a tool that does network IO)
 *     state_ownership: []
 *     external_io:     []
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { createGetWeatherTool } from './getWeatherTool.js';

export const info = {
  id: 'weather',
  name: 'Weather',
  description: 'Current conditions and short forecast for a location (Open-Meteo, no API key required).',
  version: '1.0.0',
  // The reference add-on, so the metadata is spelled out rather than implied.
  // Opted into the Settings checkbox: an install that asks nothing about weather should not pay
  // for the tool schema. Default-off, because enabledByDefault defaults to false.
  checkbox: true,
  // Nothing to resume on re-enable: there is no stored state and no poll loop.
  syncOnEnable: 'none',
  surfaces: { tools: true },
  // The PluginInfo contract this package was written against. The loader refuses a package
  // whose declared apiVersion the host does not implement, with a message naming the field.
  apiVersion: '1',
};

export async function registerTools(_deps: PluginDeps): Promise<RegisteredTool[]> {
  return [createGetWeatherTool()];
}

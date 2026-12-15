/**
 * @file orchestrator/src/io/llmConnections/seed.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — one-time migration from env profiles to named rows
 * @description
 * The old shape defined named connections in DIBBLER_LLM_PROFILES. On the first boot after the
 * registry migration the table is empty, so this translates each env profile into a row and makes
 * the previously-active name active. It runs only when the caller has already established that the
 * table is empty; a non-empty table is never rewritten. A profile whose provider kind can be
 * inferred from its name/baseUrl keeps that identity (so the shared credential continues to be the
 * one that resolved before); anything else becomes a per-row-key openai-compatible connection.
 *
 * @api-declaration
 * seedLlmConnectionsFromProfiles(store, profiles, activeName, visionCapableNames).
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres via the store)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */
import type { LlmProfile } from '../llm/profiles.js';
import type { LlmConnectionKind, LlmConnectionStore } from './types.js';

function inferKind(name: string, profile: LlmProfile): LlmConnectionKind {
  if (profile.kind === 'openrouter') return 'openrouter';
  if (profile.kind === 'anthropic') return 'anthropic';
  const baseUrl = profile.baseUrl ?? '';
  if (name === 'deepseek' || baseUrl.includes('api.deepseek.com')) return 'deepseek';
  if (name === 'opendesign' || baseUrl.includes('open-design')) return 'opendesign';
  if (name.includes('opencode-go') || baseUrl.includes('inference/go')) return 'opencode-go';
  if (baseUrl.includes('generativelanguage.googleapis.com')) return 'gemini';
  return 'openai-compatible';
}

export interface SeedResult {
  created: number;
  activeName: string | null;
  skipped: string[];
}

export async function seedLlmConnectionsFromProfiles(
  store: LlmConnectionStore,
  profiles: Record<string, LlmProfile>,
  activeName: string | null,
  visionCapableNames: readonly string[],
): Promise<SeedResult> {
  const created: { id: string; name: string }[] = [];
  const skipped: string[] = [];

  for (const [name, profile] of Object.entries(profiles)) {
    const kind = inferKind(name, profile);
    try {
      const row = await store.create({
        name,
        kind,
        model: profile.model,
        ...(kind === 'anthropic' || kind === 'openai-compatible' ? { apiKey: profile.apiKey } : {}),
        ...(kind === 'anthropic' || kind === 'openai-compatible' ? { baseUrl: profile.baseUrl } : {}),
        supportsVision: visionCapableNames.includes(name),
        ...(profile.provider?.order ? { providerOrder: profile.provider.order } : {}),
        allowFallbacks: profile.provider?.allowFallbacks ?? true,
        ...(profile.provider?.quantizations ? { quantizations: profile.provider.quantizations } : {}),
        reasoningHistory: profile.reasoningHistory ?? 'tool-call-turns',
      });
      created.push({ id: row.id, name });
    } catch (err) {
      // A single malformed legacy profile must not strand every other connection; the caller logs
      // the skip and boot continues with whatever did translate.
      skipped.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const chosen = created.find((row) => row.name === activeName) ?? created[0];
  if (chosen) await store.activate(chosen.id);
  return { created: created.length, activeName: chosen?.name ?? null, skipped };
}

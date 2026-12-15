/**
 * @file orchestrator/src/io/llm/openaiCompatible.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the OpenAI-compatible provider modules
 * @description
 * The split moved the adapter into ./openaiCompatible/: the public config shape in types.ts, the
 * blank-turn/abort/error judgements in model.ts, the live model and upstream-provider catalogs in
 * models.ts, and the streaming/non-streaming provider factory in provider.ts. This file only
 * composes them back into the surface io/llm/index.ts already imports, so no caller had to
 * change.
 *
 * It deliberately holds no code of its own. Anything added here would re-blend the roles the
 * split separated; put new behaviour in the module that owns it and re-export the name.
 *
 * types.ts declares OpenAiCompatibleConfig twice on purpose: the two interfaces merge into one
 * type, and moving either block elsewhere would silently drop half its fields.
 *
 * @api-declaration
 * Same names as before the split: OpenAiCompatibleConfig, listOpenAiCompatibleModels(config),
 *   listOpenAiCompatibleModelProviders(config, modelId), and
 *   createOpenAiCompatibleLlmProvider(config)
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */
export type { OpenAiCompatibleConfig } from './openaiCompatible/types.js';
export { listOpenAiCompatibleModels, listOpenAiCompatibleModelProviders } from './openaiCompatible/models.js';
export { createOpenAiCompatibleLlmProvider } from './openaiCompatible/provider.js';

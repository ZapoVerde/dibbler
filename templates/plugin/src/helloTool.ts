/**
 * @file templates/plugin/src/helloTool.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — the __TOOL_NAME__ RegisteredTool
 * @description
 * A deliberately trivial first tool: it validates its arguments the way a real tool should and
 * returns structured data rather than prose. Replace it with the domain tool you actually want,
 * or add more files beside it and return them all from `registerTools`.
 *
 * The shape to copy:
 *   - `definition.parameters` is a JSON Schema; `additionalProperties: false` keeps the model from
 *     inventing fields;
 *   - `handler` validates `args` (the model is untrusted input) and throws a message the turn can
 *     show when the call is wrong;
 *   - the handler returns data, not Markdown. A `displayHint` is how a tool adds an artifact to
 *     the answer when it has one (see orchestrator/src/orchestrator/toolRegistry.ts).
 *
 * @api-declaration
 *   createHelloTool() — returns the __TOOL_NAME__ RegisteredTool; no constructor dependencies
 *
 * @contract
 *   assertions:
 *     purity:          impure (a tool handler; this one does no external IO)
 *     state_ownership: []
 *     external_io:     []
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

interface HelloArgs {
  name: string;
}

function isHelloArgs(value: unknown): value is HelloArgs {
  if (typeof value !== 'object' || value === null) return false;
  const args = value as Record<string, unknown>;
  return typeof args.name === 'string' && args.name.trim() !== '';
}

export function createHelloTool(): RegisteredTool {
  return {
    definition: {
      name: '__TOOL_NAME__',
      description:
        'Scaffold demonstration: greet one person by name. Replace this tool with the real capability.',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Who to greet.',
          },
        },
        required: ['name'],
        additionalProperties: false,
      },
    },
    handler: async (args) => {
      if (!isHelloArgs(args)) {
        throw new Error('__TOOL_NAME__ requires a non-empty name: string argument');
      }
      return { message: `Hello, ${args.name.trim()} — from the __PLUGIN_ID__ plugin.` };
    },
  };
}

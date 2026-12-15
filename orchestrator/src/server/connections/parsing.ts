/**
 * @file orchestrator/src/server/connections/parsing.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the connection body parsers
 * @description
 * The public import boundary for the admin connection request-body parsers. Five route modules
 * import from this path, so this file stays a façade rather than forcing them to care where the
 * implementation moved. It contains no implementation and must not accumulate any again.
 *
 * The parsers were one 312-line file, over the §10 budget. They are now split along the seams their
 * own preamble already implied, one role per module under connections/parsing/:
 *
 *   common.ts         Pure Function — record, strings: the shared shape guards
 *   text.ts           Pure Function — parseConnectionCreate, parseConnectionUpdate,
 *                     parseConnectionCatalog and the LLM_KINDS list
 *   image.ts          Pure Function — parseImageConnectionCreate, parseImageConnectionUpdate and
 *                     the IMAGE_KINDS/IMAGE_PURPOSES lists
 *   grounding.ts      Pure Function — parseGroundingConnectionCreate,
 *                     parseGroundingConnectionUpdate and GROUNDING_KINDS
 *   visionConnections.ts Pure Function — parseVisionConnectionCreate, parseVisionConnectionUpdate
 *   decisionModels.ts Pure Function — parseDecisionModelCreate, parseDecisionModelUpdate and
 *                     DECISION_PROVIDERS
 *   defaults.ts       Pure Function — parseVisionSettings, parseDecisionDefault, parseChatDefault,
 *                     parseMemoryDefault
 *
 * Behaviour is unchanged: the same accepted shapes, the same defaults, and the same rejection — an
 * invalid shape still returns undefined so the route answers 400.
 *
 * @api-declaration
 * parseConnectionCreate, parseConnectionUpdate, parseConnectionCatalog, parseImageConnectionCreate,
 * parseImageConnectionUpdate, parseGroundingConnectionCreate, parseGroundingConnectionUpdate,
 * parseVisionConnectionCreate, parseVisionConnectionUpdate,
 * parseDecisionModelCreate, parseDecisionModelUpdate,
 * parseVisionSettings, parseDecisionDefault, parseChatDefault, parseMemoryDefault — the same names
 * and signatures HEAD exported.
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export {
  parseConnectionCreate,
  parseConnectionUpdate,
  parseConnectionCatalog,
} from './parsing/text.js';
export {
  parseImageConnectionCreate,
  parseImageConnectionUpdate,
} from './parsing/image.js';
export {
  parseGroundingConnectionCreate,
  parseGroundingConnectionUpdate,
} from './parsing/grounding.js';
export {
  parseVisionConnectionCreate,
  parseVisionConnectionUpdate,
} from './parsing/visionConnections.js';
export {
  parseDecisionModelCreate,
  parseDecisionModelUpdate,
} from './parsing/decisionModels.js';
export {
  parseVisionSettings,
  parseDecisionDefault,
  parseChatDefault,
  parseMemoryDefault,
} from './parsing/defaults.js';

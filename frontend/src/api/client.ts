/**
 * @file frontend/src/api/client.ts
 * @stamp 2026-11-13
 * @architectural-role Pure Function — compatibility façade re-exporting the browser's HTTP client modules
 * @description
 * The public import boundary for the browser's HTTP client. Every caller in frontend/src imports
 * these names from this path, so it stays a re-export list rather than forcing those callers to
 * care where the implementation moved. This file contains no implementation and must not
 * accumulate any again.
 *
 * It used to be a single 1,497-line module holding fourteen endpoint families — one honest role
 * (IO Wrapper) at five times the §10 budget. The split groups functions by the /v1 family they
 * call, with the shared fetch plumbing isolated so the endpoint modules share only that:
 *
 *   clientHttp.ts              ApiError, parseErrorBody, authHeaders, jsonRequest, adminJson
 *   clientCore.ts              whoami/me/integrations/timezone/tools/upload/chat stream/abort/status
 *   clientChat.ts              chats, messages, swipe/edit/truncate/fork/archive, folders
 *   clientAdminUsers.ts        usage reports, workspace members, Cloudflare Access sync
 *   clientAdminConnections.ts  credentials, active profile, LLM/image/grounding connections, decision models
 *   clientAdminSettings.ts     vision/decision/timezone/recipe/notification/private-section/calendar/chat-memory/google settings
 *   clientEntities.ts          entities, timeline events, projector
 *   clientVision.ts            vision config/models/images/lines/thumbnail/ingest
 *   clientIrc.ts               IRC settings/status/downloads/connections
 *   clientGithub.ts            the caller's GitHub token and write switch
 *   clientWhatsapp.ts          the caller's WhatsApp link status
 *   clientBooks.ts             book records/library/latest/cover/progress
 *
 * The function bodies moved verbatim: same error messages, headers, status handling and response
 * parsing. Only imports and file boundaries changed.
 *
 * @api-declaration
 * Re-exports every name this path exported before the split, with identical signatures. The
 * interface names block is type-only (whoami/me/integrations shapes); everything else is a value.
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export {
  ApiError,
  parseErrorBody,
  authHeaders,
} from './clientHttp.js';

export {
  whoami,
  getMe,
  updateMyName,
  getMyIntegrations,
  getMyIntegrationAuthUrl,
  setMyNotionIntegration,
  disconnectMyIntegration,
  getTimezone,
  callTool,
  uploadAttachment,
  chatCompletionStream,
  abortTurn,
  getChatTurnStatus,
  listTools,
} from './clientCore.js';

export {
  listChats,
  createChat,
  getChat,
  updateChat,
  deleteChat,
  deleteMessage,
  truncateMessagesFrom,
  editMessageContent,
  swipeMessage,
  forkChat,
  archiveChat,
  listFolders,
  createFolder,
  deleteFolder,
} from './clientChat.js';

export {
  getUsageReport,
  getToolUsageReport,
  getProviderLimitsReport,
  adminListUsers,
  adminCreateUser,
  adminUpdateUser,
  adminRevokeUserAccess,
  adminGetAccessSync,
  adminApplyAccessSync,
  adminGetAccessConfig,
  adminSetAccessConfig,
} from './clientAdminUsers.js';

export {
  adminListCredentials,
  adminSetCredential,
  adminGetActiveProfile,
  adminSetActiveProfile,
  adminSetGroundingFallback,
  adminListModelsForProfile,
  adminListConnections,
  adminCreateConnection,
  adminUpdateConnection,
  adminDeleteConnection,
  adminActivateConnection,
  adminSetChatFallback,
  adminListConnectionModels,
  adminListDraftConnectionModels,
  adminListConnectionProviders,
  adminTestConnection,
  adminListImageConnections,
  adminCreateImageConnection,
  adminUpdateImageConnection,
  adminDeleteImageConnection,
  adminActivateImageConnection,
  adminListGroundingConnections,
  adminCreateGroundingConnection,
  adminUpdateGroundingConnection,
  adminDeleteGroundingConnection,
  adminActivateGroundingConnection,
  adminListVisionConnections,
  adminCreateVisionConnection,
  adminUpdateVisionConnection,
  adminDeleteVisionConnection,
  adminActivateVisionConnection,
  adminListDecisionModels,
  adminCreateDecisionModel,
  adminUpdateDecisionModel,
  adminDeleteDecisionModel,
  adminTestDecisionModel,
  adminListEmbeddingSpaces,
  adminCreateEmbeddingSpace,
  adminDeleteEmbeddingSpace,
  adminActivateEmbeddingSpace,
  adminStartEmbeddingTransfer,
  adminPauseEmbeddingTransfer,
  adminCancelEmbeddingTransfer,
} from './clientAdminConnections.js';

export {
  adminGetVisionSettings,
  adminSetVisionSettings,
  adminGetDecisionSettings,
  adminSetDecisionSettings,
  adminGetTimezone,
  adminSetTimezone,
  adminGetDefaultRecipeServings,
  adminSetDefaultRecipeServings,
  adminGetNotificationSettings,
  adminSetNotificationSettings,
  getPrivateSectionsSettings,
  adminSetPrivateSectionsSettings,
  adminGetCalendarSettings,
  adminSetCalendarSettings,
  adminGetChatMemorySettings,
  adminSetChatMemorySettings,
  adminGetGoogleCalendarSettings,
  adminSetGoogleCalendarSettings,
} from './clientAdminSettings.js';

export {
  listEntities,
  getEntity,
  listEvents,
  projectEvents,
} from './clientEntities.js';

export {
  getVisionConfig,
  saveVisionConfig,
  ingestVisionImage,
  getVisionModels,
  getVisionImages,
  getVisionLines,
  getVisionThumbnail,
} from './clientVision.js';

export {
  getIrcSettings,
  setIrcSettings,
  getIrcStatus,
  listIrcDownloads,
  downloadIrcFile,
  listIrcConnections,
  createIrcConnection,
  updateIrcConnection,
  deleteIrcConnection,
  activateIrcConnection,
} from './clientIrc.js';

export {
  getGithubCredential,
  setGithubCredential,
  deleteGithubCredential,
  setGithubWriteEnabled,
} from './clientGithub.js';

export { getExtensions, setMyCredential } from './clientExtensions.js';

export {
  adminListPlugins,
  adminSetPlugins,
  getPluginCatalog,
} from './clientPlugins.js';

export type {
  PluginSummary,
  PluginListResult,
  PluginCatalogEntry,
} from './clientPlugins.js';

export {
  getWhatsappStatus,
  linkWhatsapp,
  disconnectWhatsapp,
} from './clientWhatsapp.js';

export {
  listBookRecords,
  listBookLibrary,
  getLatestBook,
  fetchBookCover,
  saveBookProgress,
} from './clientBooks.js';

export type {
  WhoAmI,
  MeProfile,
  MyIntegrations,
} from './clientCore.js';

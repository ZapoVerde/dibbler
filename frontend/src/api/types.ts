/**
 * @file frontend/src/api/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — type-only re-export façade over api/types/*
 * @description
 * Hand-written response shapes for Dibbler's tool-call and chat endpoints, grouped into one
 * module per endpoint family under api/types/ and re-exported here unchanged. This façade exists
 * so every existing `import type { … } from '…/api/types'` keeps working; it declares nothing of
 * its own and imports no runtime value.
 *
 * GET /v1/tools/openapi.json mechanically reports every tool's response schema as `{}`
 * (orchestrator/src/server/openApiToolServer.ts) — there is no machine-readable response contract
 * to generate these from. Every interface is copied by hand from the corresponding plugin tool
 * handler's `return` statement (file noted per type in the family module). If a handler's return
 * shape changes, that module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * Re-exports every response shape the old single-file module exported; the module each name comes
 * from names its endpoint family (chat, lists, calendar, irc, temporal, admin settings, admin
 * connections, authoring, entities, vision, personal, integrations, usage, admin users, books).
 *
 * Two families are a package's own now, each beside the view that renders it:
 * the Email package's `ui/api-types.ts` and `plugins/recipes/ui/api-types.ts`. Two exceptions stay here
 * because a core view renders them: `GenerateShoppingListResult` (ShoppingView) and the
 * `DecisionModelProviderKind` vocabulary the email shapes reuse.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export type {
  ListItemPriority,
  ListItem,
  ShoppingListResult,
  AddListItemResult,
  UpdateListItemResult,
  CompleteListItemResult,
  CreateListResult,
  DeleteListItemResult,
  DeleteListResult,
  ListSummary,
  UpdateListSettingsResult,
  WorkspaceMember,
  SetListSharesResult,
  GenerateShoppingListResult,
} from './types/lists.js';

export type {
  CalendarSource,
  CalendarVisibility,
  CalendarEvent,
  CreateCalendarEventResult,
  CalendarSettings,
} from './types/calendar.js';

export type {
  IrcSettings,
  IrcConnection,
  IrcConnectionList,
  IrcConnectionPatch,
  IrcStatus,
  IrcSettingsPatch,
  IrcSearchResult,
  IrcIndexResult,
  IrcDirectSearchResult,
  IrcDirectDownloadResult,
  IrcDownloadStatus,
  IrcDownloadEntry,
  IrcDownloadList,
  IrcDownloadRetryResult,
} from './types/irc.js';

export type {
  TimerStatus,
  ActiveTimer,
  ScheduledJobStatus,
  ScheduledAlarm,
  TemporalState,
} from './types/temporal.js';

export type {
  NotificationSettings,
  PrivateSectionsSettings,
  GoogleCalendarSettings,
  ChatMemorySettings,
} from './types/adminSettings.js';

export type {
  ChatCompletionResponse,
  ChatMessage,
  StagedAttachment,
  ChatThumbnail,
  StagedImage,
  ChatParams,
  ChatSummary,
  ChatSessionRow,
  StoredChatMessage,
  SwipeDirection,
  SwipeResult,
  ChatTurnStatus,
  ChatDetail,
  ChatTurn,
  ChatStep,
  ChatTurnLive,
  ChatTurnLiveFrame,
  ChatTurnResponse,
  ActiveChatTurn,
  ChatTurnInput,
  Folder,
} from './types/chat.js';

export type {
  ChatThemeStatus,
  ChatThemeSummary,
  ChatThemeState,
} from './types/chatTheme.js';

export type {
  CredentialSummary,
  ActiveProfileSetting,
  LlmConnectionKind,
  LlmConnectionSummary,
  ReasoningHistory,
  CreateConnectionInput,
  ConnectionCatalogInput,
  UpdateConnectionInput,
  ConnectionTestResult,
  ImageConnectionKind,
  ImageConnectionPurpose,
  ImageConnectionSummary,
  GroundingConnectionKind,
  GroundingConnectionSummary,
  VisionConnectionKind,
  VisionConnectionSummary,
  DecisionModelProviderKind,
  DecisionModelSummary,
  ProfileModelsResult,
  EmbeddingProviderKind,
  EmbeddingTransferStatus,
  EmbeddingCoverage,
  EmbeddingTransferSummary,
  EmbeddingSpaceSummary,
  EmbeddingSpacesResponse,
  CreateEmbeddingSpaceInput,
} from './types/adminConnections.js';

export type {
  NoteState,
  NoteSummary,
  NoteDetailResult,
  CreateNoteResult,
  DeleteNoteResult,
  SaveDocumentResult,
  DocumentSummary,
  DocumentDetailResult,
  PromptPreset,
  PromptStackMarkerKey,
  PromptStackSlot,
  PromptStack,
  PromptStackPreviewItem,
  PromptStackPreview,
} from './types/authoring.js';


export type {
  EntityKind,
  EventKind,
  EntitySummary,
  EntityAlias,
  TimelineEvent,
  EventKindCount,
  SpendMonth,
  EntityDetail,
} from './types/entities.js';

export type {
  VisionImageType,
  VisionBalanceStatus,
  VisionModelOption,
  VisionProfileCatalog,
  VisionConfig,
  VisionImageSummary,
  VisionLine,
  VisionIngestResult,
} from './types/vision.js';

export type {
  QuoteKind,
  Quote,
  PunchQuoteResult,
  Goal,
  PostmortemFactor,
  Postmortem,
  PostmortemPatterns,
  ChecklistItem,
  Checklist,
  CompleteChecklistItemResult,
} from './types/personal.js';

export type {
  GithubCredentialStatus,
  WhatsappStatus,
  WhatsappLinkResult,
} from './types/integrations.js';

export type {
  UsageKind,
  UsageScope,
  UsageTotals,
  UsageKindRow,
  UsageModelRow,
  UsageUserRow,
  UsageDayRow,
  UsageCallRow,
  ToolCatalogEntry,
  UsageReport,
  ToolUsageTotals,
  ToolUsageToolRow,
  ToolUsageDayRow,
  ToolUsageUserRow,
  ToolUsageCallRow,
  ToolUsageReport,
  LimitProviderId,
  ProviderLimitState,
  LimitLevel,
  WindowProjection,
  LimitWindow,
  BalanceFigure,
  SpendFigure,
  KeyCap,
  LimitAssessment,
  LocalSpend,
  ProviderLimit,
  ProviderLimitsReport,
} from './types/usage.js';

export type {
  UserSummary,
  UserList,
  AccessConfig,
  AccessSyncReport,
} from './types/adminUsers.js';

export type {
  BookRecordStatus,
  BookRecordSort,
  BookRecord,
  BookRecordList,
  BookFileFormat,
  BookProgress,
  DownloadedBook,
  BookLibrary,
  LatestBookResponse,
  BookProgressPatch,
  BookProgressResponse,
} from './types/books.js';

export type {
  ExtensionStatus,
  ExtensionKind,
  ExtensionScope,
  ExtensionValue,
  ExtensionField,
  ExtensionEntry,
  ExtensionsResponse,
} from './types/extensions.js';

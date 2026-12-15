/**
 * @file orchestrator/src/io/llm/types.ts
 * @stamp 2026-10-21
 * @architectural-role Pure Function — shared types only, no behavior
 * @description
 * The interface every LLM provider adapter implements. principles.md §6 (The Reasoning
 * Layer is Replaceable): this is the seam — orchestrator/loop.ts is written against
 * LlmProvider, never against a named vendor's request/response shape. Swapping providers means
 * writing a new adapter behind this interface, not touching the loop.
 *
 * @api-declaration
 * LlmMessage, ToolDefinition, ToolCall, LlmTurn, LlmUsage, LlmProvider — see inline docs
 * LlmProvider.completeStream — optional streaming capability: text deltas, provider-native
 *   reasoning deltas (separately), and tool calls assembled from streamed fragments, returning
 *   the same LlmTurn shape complete() does. Optional so a provider that can't stream (the stub)
 *   and every existing caller compile unchanged.
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */

export type LlmRole = 'system' | 'user' | 'assistant' | 'tool';

/** How much of a chat's stored assistant reasoning is carried into later turns, as a per-connection
 *  setting (llm_connections.reasoning_history):
 *    enabled          every prior assistant reply replays its reasoning;
 *    tool-call-turns  only replies whose turn actually called a tool replay theirs;
 *    disabled         no prior reply replays any.
 *  This policy governs history only. A reasoning model's follow-up round after a tool result always
 *  replays its own reasoning, because DeepSeek/xAI reject the continuation without it — that is a
 *  wire requirement, not a user preference. */
export type ReasoningHistory = 'enabled' | 'tool-call-turns' | 'disabled';

export interface LlmImageAttachment {
  /** e.g. "image/png", "image/jpeg", "image/webp", "image/gif" — validated at the server boundary
   *  (server/openai.ts), trusted as-is by the time it reaches an adapter. */
  mimeType: string;
  /** Raw base64 payload, no "data:...;base64," prefix. */
  base64: string;
}

export interface LlmMessage {
  role: LlmRole;
  content: string;
  /** Set only on a 'user' message: images to attach alongside the text content, this turn only.
   *  Never persisted (see util/attachmentContext.ts) — same ephemeral, client-resent shape as a
   *  text attachment's Markdown. Only meaningful when the resolved LlmProvider's own
   *  supportsVision is true; server/httpServer.ts is the one place that check happens, before any
   *  adapter ever sees a message carrying this. */
  images?: LlmImageAttachment[];
  /** Set only when role === 'tool': echoes the ToolCall.id this message answers. */
  toolCallId?: string;
  /** Set only on an assistant message that requested tool calls. Required for a follow-up
   *  complete() call to be well-formed: a real provider rejects a 'tool' message whose
   *  toolCallId doesn't trace back to a toolCalls entry on a preceding assistant message —
   *  this is what makes that possible when history is replayed. */
  toolCalls?: ToolCall[];
  /** The provider's own reasoning text for an assistant message. On a tool-call round inside the
   *  current turn it is always replayed: DeepSeek/xAI reject the follow-up request without it.
   *  On a replayed history row it is present only when the caller selected it, and the adapter's
   *  ReasoningHistory policy decides whether it reaches the wire. Never rendered as reply content
   *  and never merged into `content`. */
  reasoning?: string;
  /** Set on a replayed assistant history row: whether the turn that produced that reply called at
   *  least one tool. Read only by the ReasoningHistory policy ('tool-call-turns'); never sent to a
   *  provider and meaningless on a user/tool row. */
  usedTools?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema for the tool's arguments. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export interface LlmUsage {
  /** Total input tokens as the provider reports them. For OpenAI-shaped usage this includes
   *  cached input; Anthropic's input_tokens excludes cache reads/writes, so its adapter adds those
   *  back here to keep one meaning across providers. */
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Input tokens served from the provider cache, when the provider reports them. A subset of
   *  promptTokens for OpenAI-shaped usage; an additional bucket for Anthropic. Absent means the
   *  provider did not report cache usage — not zero. */
  cachedInputTokens?: number;
  /** Input tokens written to the provider cache, when reported (Anthropic's
   *  cache_creation_input_tokens). */
  cacheWriteTokens?: number;
  /** Reasoning/thinking tokens the provider reports separately from visible output. Absent when
   *  the provider folds reasoning into completionTokens or does not report it. */
  reasoningTokens?: number;
  /** Amount the provider reported charging, when it reports one. OpenRouter returns this on
   *  usage.cost; OpenAI and Anthropic do not, so it stays absent there rather than being estimated
   *  from a price table that would drift silently. */
  costUsd?: number;
}

export interface LlmTurn {
  /** The assistant's reply. content is '' when the turn is purely tool call(s). */
  message: LlmMessage;
  toolCalls: ToolCall[];
  /** Token accounting for this one complete() call, straight from the vendor's own response —
   *  undefined only for a provider that genuinely doesn't report it (none of the three adapters
   *  here omit it; kept optional so a future minimal adapter isn't forced to fake one). Consumed
   *  by io/llm/llmGate.ts (principles.md §14) to log usage and enforce agent_routine caps —
   *  never computed or estimated here, only relayed. */
  usage?: LlmUsage;
  /** The provider's own reasoning text for this turn — DeepSeek/xAI `reasoning_content`,
   *  OpenRouter `reasoning`, or Anthropic `thinking` blocks — when the model exposed any. Kept
   *  separate from message.content on purpose: reasoning is not reply text, and whether a caller
   *  ever shows it is a presentation decision, not this layer's. completeStream() fills the same
   *  field while also relaying the deltas live. */
  reasoning?: string;
}

export interface LlmCompleteOptions {
  /** Force the named tool to be called instead of leaving it to the model's discretion — the
   *  "forced-schema call" pattern docs/spec.md §6.1/§6.3 use for extraction, not open-ended
   *  agentic tool use. `tools` must contain exactly this one definition when set. */
  forceTool?: string;
  /** Override the profile's own model for this call only — how a live model picker (Open
   *  WebUI's connection dropdown, backed by GET /v1/models) actually takes effect per request.
   *  Falls back to the profile's configured model when unset, which is what non-chat callers
   *  (e.g. the forced-schema classification call) get, since there's no picker in that path. */
  model?: string;
  /** Per-call sampling overrides — how a chat session's own params (io/chatSessions.ts) take
   *  effect. Omitted fields are simply not sent (temperature/topP), or fall back to the
   *  provider's static config then 16384 (maxTokens) — the provider's own defaults apply. 16384
   *  (not 1024) because tool arguments can carry a whole pasted document (save_document's
   *  contentMarkdown): anything smaller truncates the model's tool-call JSON mid-string on a
   *  real document and crashes the turn (see openaiCompatibleWire.ts's fromOaiResponse). */
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  /** Cancels this call — the caller's own decision to stop waiting (a Stop button, a dropped
   *  client). Threaded straight into fetchWithRetry's fetch, so aborting rejects the call with
   *  the fetch's own AbortError; io/httpRetry.ts deliberately never retries an abort, and neither
   *  adapter rewraps it into a provider error. Aborting after a response has started streaming
   *  tears down the body iterator the same way, so a streaming call stops mid-turn. */
  signal?: AbortSignal;
}

export interface LlmProvider {
  readonly name: string;
  /** The connection's configured default model. Optional so a stub/fake provider does not have to
   *  invent one; the usage gate records this on every llm_calls row when present, and a per-call
   *  options.model override takes precedence over it. */
  readonly model?: string;
  /** Stable identity of the named connection this provider was built from, when there is one.
   *  Logged as a snapshot on llm_calls so usage history survives a rename or deletion. */
  readonly connectionId?: string;
  readonly connectionName?: string;
  /** Whether this connection's configured model can accept LlmMessage.images. Set once, at
   *  construction, from the resolved LlmProfile.supportsVision (io/llm/profiles.ts) — there's no
   *  reliable way to detect this from the wire protocol itself, so it's always an explicit,
   *  admin-set flag, never inferred. server/httpServer.ts checks this before ever building a
   *  message carrying images, so a non-vision-capable connection fails the turn visibly instead of
   *  silently dropping the image or letting the model claim to have seen it (principles.md §2). */
  readonly supportsVision: boolean;
  complete(
    messages: LlmMessage[],
    tools: ToolDefinition[],
    options?: LlmCompleteOptions,
  ): Promise<LlmTurn>;
  /** Streaming counterpart to complete(): same request, same LlmTurn return shape, but text
   *  arrives incrementally through onDelta and provider-native reasoning through
   *  onReasoningDelta — always two separate channels, never reasoning mixed into reply text.
   *  Tool calls arrive to the provider as fragmented JSON, so they are assembled here and only
   *  surface on the returned LlmTurn (there is no partial-tool-call callback: a caller cannot act
   *  on a half-parsed call anyway). It must work with a non-empty tools array — agentic tool use
   *  is the primary case, not an afterthought on a chat-only path.
   *
   *  Optional: callers must fall back to complete() when absent (io/llm/stub.ts has no
   *  streaming), and an abort surfaces as the fetch's own AbortError, identical to complete(). */
  completeStream?(
    messages: LlmMessage[],
    tools: ToolDefinition[],
    onDelta: (text: string) => void,
    options?: LlmCompleteOptions,
    onReasoningDelta?: (text: string) => void,
  ): Promise<LlmTurn>;
  /** Optional capability: the live model catalog behind a dynamic model picker (server/httpServer.ts's
   *  GET /v1/models). Not every provider has one worth exposing this way — undefined means "fall
   *  back to a single static entry," not "provider is broken." Keeping this on LlmProvider rather
   *  than passing baseUrl/apiKey out to httpServer.ts separately is what keeps them private to
   *  each adapter's own closure.
   *
   *  pricing is per-token, in USD, as strings straight from the vendor (OpenRouter's /models is
   *  the only source that actually has it; DeepSeek's doesn't, so it's simply absent there — not
   *  every provider needs to invent a number). Only GET /v1/admin/settings/models (the Settings
   *  tab's model picker) surfaces it; the public GET /v1/models Open WebUI uses only ever sends
   *  bare ids (server/httpServer.ts's handleModels maps to `.id` before responding), so this
   *  field never reaches that unauthenticated route. */
  listModels?(): Promise<{ id: string; pricing?: { prompt: string; completion: string } }[]>;
  /** Optional OpenRouter-specific capability: the upstream inference providers available for one
   *  model (GET /models/{id}/endpoints), for an admin UI that pins provider order/quantization.
   *  Undefined on providers with no provider catalog. */
  listProviders?(modelId: string): Promise<
    { name: string; tag: string; quantization?: string; pricing?: { prompt: string; completion: string } }[]
  >;
}

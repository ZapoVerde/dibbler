# Chat Muse

One opt-in Dibbler add-on (`plugins/chat-muse`). It contributes one chat tool, `read_chat_mood`,
which reads the current chat and suggests a mood and a one-sentence visual scene.

This is the worked example of the **current-chat seam**:

- `ctx.chatId` is the conversation the turn belongs to; the tool never accepts a chat id as an
  argument.
- `readRecentChatMessages(ctx.db, ctx.chatId, limit)` from `@dibbler/orchestrator/chat-messages`
  reads it under the caller's scoped session, so RLS decides what is visible.
- `deps.llm` makes one nested, forced-schema call. Because the call happens inside a turn, it
  inherits that turn's call context and is metered and attributed like the turn itself.
- The tool is on request only. There is no per-message hook, poller or automatic LLM call; the
  model is told to call it only when the user explicitly asks how the chat feels or wants a visual
  suggestion.

## Verify

```bash
npm run verify --workspace=@dibbler/plugin-chat-muse
# or
npx tsc -p plugins/chat-muse && node plugins/chat-muse/scripts/verify-chat-muse.mjs
```

The verify fakes Postgres and the LLM provider and checks the happy path, the refusal without a
chat id, the empty-chat path, argument validation, the prompt's privacy instruction, and that an
empty chat spends no model call.

After enabling Chat Muse in **Settings → Extensions**, tick `read_chat_mood` in the chat's tool
list (or let the model discover it with `list_tools`). It is not in the everyday default set,
because it is an occasional request rather than a per-turn cost.

## Extending

- A real background image still needs a **UI seam** in chat; the generated registry covers tabs,
  rails and Extensions panels, not a chat settings section. Until that exists, this tool's scene is
  text the user can act on.
- If you add a view, ship `ui/registry.ts` and the manifest's `surfaces.views` entry; no core edit
  is needed.
- Keep the privacy instruction and the output caps. The model sees the transcript, so the guard is
  the prompt plus the short mood/scene shape, not a redaction pass.

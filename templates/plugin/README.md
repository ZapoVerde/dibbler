# __PLUGIN_NAME__

One Dibbler add-on package (`plugins/__PLUGIN_ID__`), created by `npm run new:plugin`.

It contributes one chat tool, `__TOOL_NAME__`, and is opt-in in Settings → Extensions. The first
build and verify are already wired:

```bash
npm run verify --workspace=@dibbler/plugin-__PLUGIN_ID__
# or, if npm has not picked the new workspace up yet:
npx tsc -p plugins/__PLUGIN_ID__ && node plugins/__PLUGIN_ID__/scripts/verify-hello.mjs
```

## Where to change things

| Want | File |
|---|---|
| Rename or replace the tool | `src/helloTool.ts` |
| Add more tools | new files beside it, returned from `registerTools` in `src/index.ts` |
| Change what Settings shows | `info.name` / `info.description` in `src/index.ts` |
| Add a setting or credential | declare it on `info.config` (see `plugins/recipes/src/index.ts`) |
| Add a table | `plugins/__PLUGIN_ID__/migrations/` and a purge declaration (see `docs/modularity.md` §11) |
| Add a tab | `ui/` plus `ui/registry.ts` (the shell globs it; no core edit — see `docs/development.md`) |
| Add a route family | `registerRoutes` in `src/index.ts` (see a drop-in package's `src/index.ts`) |

## The loop

```bash
npm run dev                 # Vite UI against the running stack
npm run watch -- __PLUGIN_ID__   # rebuild this package on every save
npm run verify              # repo-wide; or just this workspace as above
```

Server code is installed by rebuild, not at runtime — `docs/modularity.md` §6 explains why a
remote install button would be remote code execution with the household's secrets. `docs/development.md`
has the full loop.

## The rules that matter

- Validate `args` in the handler. The model is untrusted input.
- Return data, not prose; use `displayHint` for an artifact.
- Use `deps.db` with the caller's scope; never reach for the raw pool or the field cipher.
- In a chat turn, `ctx.chatId` names the conversation. Read it with
  `readRecentChatMessages(ctx.db, ctx.chatId, limit)` from
  `@dibbler/orchestrator/chat-messages`; do not accept a chat id as a tool argument or guess the
  newest chat. It is undefined for an external OpenAPI call.
- Declare every setting/credential name you own, so a purge can name what it removes.
- Add a check to `scripts/verify-hello.mjs` for every guarantee this package makes.

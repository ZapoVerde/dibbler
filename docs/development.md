# Development loop

*The local loop, the plugin scaffold, and the boundary that keeps it safe. Read `docs/modularity.md`
§6 for why installation is a rebuild; this document is the day-to-day.*

## The short version

```bash
npm install                 # once; also links every workspace
npm run dev                 # Vite UI + orchestrator compile watcher
npm run dev -- my-package   # ... plus one linked drop-in package
DIBBLER_DEV_NO_WATCH=1 npm run dev   # UI only
npm run watch -- --all      # compile every package on save
npm run verify              # the repo-wide gate
```

`npm run dev` does **not** start a second orchestrator or database. Vite proxies `/v1` to
`http://127.0.0.1:8787` (`frontend/vite.config.ts`), so the UI talks to whatever stack is already
running — the deployed one, normally. That is why the UI loop is instant while the server loop is
still a rebuild.

## Scaffold a package

```bash
npm run new:plugin -- coffee
npm run new:plugin -- coffee --name "Coffee Log" --description "Track the deployment's coffee beans."
```

That creates `plugins/coffee` from `templates/plugin`: a manifest, a typed entry point, one
dependency-free tool, a verify script, and a README with the "where to change things" map. It does
not install dependencies — the only dependency is the workspace orchestrator, already linked — but
it does record the workspace in `package-lock.json` and add the Dockerfile's `package.json` copy
line, because `npm ci` in the image needs both. The image build itself is generic (`npm run build`),
so there is no build line to add.

```bash
npx tsc -p plugins/coffee
node plugins/coffee/scripts/verify-hello.mjs
```

Then enable it in Settings → Extensions after the next deploy (the package is opt-in).

## What is easy, and what is still a rebuild

| Change | Loop |
|---|---|
| A view's TSX/CSS | Vite HMR — save and look |
| A core view | Vite HMR |
| A tool, route, job, migration | `npm run watch -- <id>`, then rebuild/restart the stack |
| A new package | scaffold, build, deploy, enable |
| A package in its own repo | `scripts/link-dropin.sh <path>`, then `npm run watch -- <id>`; deploy stages it (docs/external-plugins.md) |
| A new tab | `ui/` plus `ui/registry.ts` — no core edit |

A server change is installed by rebuild because the plugin process holds the field-encryption key,
the Postgres pool and every provider credential. Runtime install from a URL would be remote code
execution with the deployment's secrets. `docs/modularity.md` §6 is the reasoning; this is the
consequence you feel.

## Anatomy of a package

```
plugins/<id>/
  package.json        name @dibbler/plugin-<id>, main dist/index.js
  tsconfig.json       extends ../../tsconfig.base.json
  src/index.ts        info + registerTools (+ optional registerRoutes,
                      startBackgroundJobs, registerProjectionSources)
  src/<tool>.ts       one RegisteredTool: definition + handler
  scripts/verify-*.mjs
  migrations/         only when the package owns a table
  ui/                 only when the package owns a tab
```

`registerTools` is the only required hook. Each optional hook is described at the top of
`orchestrator/src/orchestrator/pluginLoader.ts`; the in-tree packages are the reference for
settings, credentials, routes and views.

## Working with the current chat

A tool handler receives `{ userId, db, chatId }` during a chat turn. `chatId` is undefined for a
stateless turn (Open WebUI) and for an external OpenAPI invocation, so a tool that needs the
conversation should fail clearly instead of guessing the newest chat.

```ts
import { readRecentChatMessages } from '@dibbler/orchestrator/chat-messages';

async handler(args, ctx) {
  if (!ctx.chatId) throw new Error('this tool only works inside a chat');
  const messages = await readRecentChatMessages(ctx.db, ctx.chatId, 16);
  // ...
}
```

The helper reads under the caller's scoped session, so RLS decides visibility; it returns
oldest-first rows and clamps the limit to 1–50. The core `get_recent_messages` tool is the
model-facing version of the same read. A nested `deps.llm` call inside a tool inherits the turn's
call context and is metered with it; a call from a route or background job is standalone and needs
`runWithCallContext`.

`plugins/chat-muse` is the worked example: `read_chat_mood` reads the current chat, makes one
forced-schema LLM call, and returns a mood and a scene only when asked.

## The rules worth repeating

- **Validate `args` in the handler.** The model is untrusted input.
- **Return data, not prose.** Use `displayHint` when the tool produced an artifact the answer should
  carry.
- **Use the caller's scope.** `deps.db` sessions and the per-call context keep RLS honest; do not
  reach for the raw pool or the cipher.
- **Declare what you own.** Every setting, credential and table name goes on `info`, so the purge
  can name what it removes.
- **Every guarantee gets a check.** `docs/verification.md` is the style: a script that fails loudly,
  not a promise in a comment.

## What is deliberately not here yet

These are the next enablers, in the order they pay off:

1. **A few typed slots** — `chat.backdrop`, `chat.settings.section`, `landing.footer` — so a package
   can extend chrome without reaching into the shell.
2. **A small `plugin_kv` store**, so a trivial add-on does not need a schema to remember one value.
3. **Theme-as-data** — token maps plus an optional backdrop, validated by `verify-theme.mjs`; never
   arbitrary CSS.

The generated UI registry landed first: every package that ships UI declares itself in
`ui/registry.ts`, and `frontend/src/lib/pluginViews.ts` globs those modules at build time. Adding a
view no longer touches core.

None of those require relaxing the trust boundary, and each removes a manual step rather than a
guarantee.

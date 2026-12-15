# Builds the whole npm-workspaces monorepo (orchestrator + every plugin) into one image. Not
# optimized for layer size or a slim final stage — this is a homelab deployment of a handful of
# small packages, not a public image; correctness and simplicity win over that here.
FROM node:22-alpine
WORKDIR /app

# docs/spec.md §6.6: the documents plugin shells out to a real `git` binary (plugins/documents/src/
# gitRepo.ts) to commit into each user's own local content repo — no remote, no push, so nothing
# beyond the binary itself is needed here.
RUN apk add --no-cache git

COPY package.json package-lock.json tsconfig.base.json ./
COPY orchestrator/package.json orchestrator/package.json
COPY plugins/document-ingestion/package.json plugins/document-ingestion/package.json
COPY plugins/documents/package.json plugins/documents/package.json
COPY plugins/shopping-analytics/package.json plugins/shopping-analytics/package.json
COPY plugins/lists/package.json plugins/lists/package.json
COPY plugins/recipes/package.json plugins/recipes/package.json
COPY plugins/notes/package.json plugins/notes/package.json
COPY plugins/checklists/package.json plugins/checklists/package.json
COPY plugins/prompt-presets/package.json plugins/prompt-presets/package.json
COPY plugins/prompt-stacks/package.json plugins/prompt-stacks/package.json
COPY plugins/calendar/package.json plugins/calendar/package.json
COPY plugins/web/package.json plugins/web/package.json
COPY plugins/notion/package.json plugins/notion/package.json
COPY plugins/weather/package.json plugins/weather/package.json
COPY plugins/github/package.json plugins/github/package.json
COPY plugins/google-drive/package.json plugins/google-drive/package.json
COPY plugins/math-utils/package.json plugins/math-utils/package.json
COPY plugins/temporal/package.json plugins/temporal/package.json
COPY plugins/notifications/package.json plugins/notifications/package.json
COPY plugins/pc-door/package.json plugins/pc-door/package.json
COPY plugins/chat-memory/package.json plugins/chat-memory/package.json
COPY plugins/whatsapp/package.json plugins/whatsapp/package.json
COPY plugins/chat-muse/package.json plugins/chat-muse/package.json
COPY frontend/package.json frontend/package.json
RUN npm ci

COPY orchestrator orchestrator
COPY plugins plugins
COPY plugins-ext plugins-ext
COPY frontend frontend
# A drop-in's UI is compiled by the frontend build below: Vite globs plugins-ext/<id>/ui and a
# package resolves its bare imports (react, fflate) from its own real path. So a drop-in's
# dependencies must be installed BEFORE the host build, not after it.
RUN for d in plugins-ext/*/; do \
      [ -f "$d/package-lock.json" ] || continue; \
      (cd "$d" && npm ci --ignore-scripts --no-audit --no-fund); \
    done
# One build command for every workspace, so a new plugin is picked up without editing this file.
# The root build compiles the orchestrator first, then every package (and the frontend) in
# workspace order; plugins resolve `@dibbler/orchestrator` from that first pass.
RUN npm run build

# Drop-in packages under plugins-ext/ are deliberately NOT npm workspaces: each is its own repo
# with its own lockfile, staged by scripts/deploy.sh. Compile them after the host, so the
# orchestrator dist and the hoisted node_modules are already in place for their imports. A package
# with no build script (a prebuilt artifact) is copied as-is; its dependencies are already above.
RUN for d in plugins-ext/*/; do \
      [ -f "$d/package.json" ] || continue; \
      (cd "$d" && npm run build --if-present); \
    done

ENV NODE_ENV=production
EXPOSE 8787
CMD ["node", "orchestrator/dist/index.js"]

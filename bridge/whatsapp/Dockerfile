FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY src ./src

ENV NODE_ENV=production
VOLUME ["/data"]

# Internal control API. Never published to the host; only the orchestrator reaches it.
EXPOSE 8791

CMD ["node", "src/index.js"]

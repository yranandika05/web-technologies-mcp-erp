# Chat host with the ERPNext MCP server and the chat UI. Build context: repository root.
# Started by compose.yml (profile "chat"); see scripts/start-all.sh.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY packages/mcp-server/package.json packages/mcp-server/package-lock.json packages/mcp-server/
COPY apps/host/package.json apps/host/package-lock.json apps/host/
RUN cd packages/mcp-server && npm ci && cd ../../apps/host && npm ci
COPY packages/mcp-server/tsconfig.json packages/mcp-server/
COPY packages/mcp-server/src packages/mcp-server/src
COPY apps/host/tsconfig.json apps/host/
COPY apps/host/src apps/host/src
RUN cd packages/mcp-server && npm run build && npm prune --omit=dev \
 && cd ../../apps/host && npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    CHAT_HOST_BIND=0.0.0.0 \
    CHAT_HOST_PORT=3000
# Same layout as the repository: mcp-servers.json and the frontend path are relative to apps/host.
WORKDIR /app
COPY --from=build /app/packages/mcp-server/package.json packages/mcp-server/
COPY --from=build /app/packages/mcp-server/node_modules packages/mcp-server/node_modules
COPY --from=build /app/packages/mcp-server/dist packages/mcp-server/dist
COPY --from=build /app/apps/host/package.json apps/host/
COPY --from=build /app/apps/host/node_modules apps/host/node_modules
COPY --from=build /app/apps/host/dist apps/host/dist
COPY apps/host/mcp-servers.json apps/host/
COPY apps/frontend apps/frontend
USER node
WORKDIR /app/apps/host
EXPOSE 3000
CMD ["node", "dist/index.js"]

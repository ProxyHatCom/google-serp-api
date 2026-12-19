# google-serp-api: HTTP API (default) or MCP server, with Google Chrome and Xvfb inside.
#   docker run --rm -p 3000:3000 -e PROXYHAT_API_KEY=... ghcr.io/proxyhatcom/google-serp-api
#   docker run --rm -i -e PROXYHAT_API_KEY=... ghcr.io/proxyhatcom/google-serp-api mcp
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json LICENSE ./
# Google refuses headless browsers, so Chrome runs headed on a virtual display.
RUN apt-get update \
 && apt-get install -y --no-install-recommends xvfb ca-certificates \
 && node node_modules/patchright/cli.js install --with-deps chrome \
 && rm -rf /var/lib/apt/lists/* /root/.cache
# Listening on all interfaces needs SERP_API_KEY (or SERP_ALLOW_OPEN=1), so the port is never open by accident.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
USER node
EXPOSE 3000
ENTRYPOINT ["node", "dist/cli.js"]
CMD ["serve"]

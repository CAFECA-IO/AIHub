# Info: (20261219 - Luphia) 多目標 Dockerfile：docker build --target gateway|web|chain-worker .
# Info: (20261219 - Luphia) 一定要指定 --target。不指定時會建出最後一個階段（web，port 3000）。
FROM node:24-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo
# Info: (20261219 - Luphia) 先複製 manifest，讓相依套件的安裝層可被快取
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/gateway/package.json apps/gateway/
COPY apps/web/package.json apps/web/
COPY apps/chain-worker/package.json apps/chain-worker/
COPY packages/db/package.json packages/db/
COPY packages/billing/package.json packages/billing/
COPY packages/auth/package.json packages/auth/
COPY packages/providers/package.json packages/providers/
COPY packages/borgchain/package.json packages/borgchain/
COPY contracts/package.json contracts/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:24-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
USER node

# Info: (20261219 - Luphia) ---- gateway：單一打包檔 + migration ----
FROM runtime AS gateway
COPY --from=build /repo/apps/gateway/dist ./dist
COPY --from=build /repo/packages/db/migrations ./migrations
ENV PORT=8080 MIGRATIONS_DIR=/app/migrations
EXPOSE 8080
CMD ["node", "dist/index.js"]

# Info: (20261219 - Luphia) ---- chain-worker ----
FROM runtime AS chain-worker
COPY --from=build /repo/apps/chain-worker/dist ./dist
CMD ["node", "dist/index.js"]

# Info: (20261219 - Luphia) ---- web：Next.js standalone 輸出 ----
FROM runtime AS web
ENV NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /repo/apps/web/public ./apps/web/public
EXPOSE 3000
CMD ["node", "apps/web/server.js"]

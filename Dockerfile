FROM node:22.18.0-bookworm-slim@sha256:752ea8a2f758c34002a0461bd9f1cee4f9a3c36d48494586f60ffce1fc708e0e AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS build
RUN npm install --global pnpm@9.0.0 --ignore-scripts
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch --frozen-lockfile
COPY . .
RUN pnpm install --frozen-lockfile
ARG NEXT_PUBLIC_COLLAB_URL
ARG API_UPSTREAM=http://api-server:3002
RUN pnpm lint && pnpm build --force

FROM build AS bundle
ARG APP
RUN case "$APP" in web|api-server|collab-server|workers) ;; *) exit 1 ;; esac && \
    mkdir /bundle && cp --parents package.json pnpm-workspace.yaml pnpm-lock.yaml apps/*/package.json packages/*/package.json /bundle && \
    cd /bundle && pnpm --filter "$APP..." install --prod --offline --frozen-lockfile && \
    cd /app && for dir in packages/*; do \
      if [ -d "/bundle/$dir/node_modules" ] || [ "$dir" = packages/types ]; then cp -r "$dir/dist" "/bundle/$dir/"; fi; \
    done && \
    if [ "$APP" = web ]; then \
      cp -r apps/web/.next apps/web/next.config.js /bundle/apps/web/ && \
      if [ -d apps/web/public ]; then cp -r apps/web/public /bundle/apps/web/; fi && \
      rm -rf /bundle/apps/web/.next/cache && test -s /bundle/apps/web/.next/BUILD_ID; \
    else \
      cp -r "apps/$APP/dist" "/bundle/apps/$APP/" && \
      if [ "$APP" = api-server ]; then cp -r packages/database/migrations /bundle/packages/database/; fi && \
      test -s "/bundle/apps/$APP/dist/index.js"; \
    fi && \
    find /bundle/apps /bundle/packages -type f \( -name '*.test.js' -o -name '*.js.map' \) -delete

FROM base AS runtime
ARG APP
ENV NODE_ENV=production
COPY --from=bundle /bundle/ ./
WORKDIR /app/apps/${APP}
USER node
CMD ["node","dist/index.js"]

FROM runtime AS web
CMD ["node","node_modules/next/dist/bin/next","start","-H","0.0.0.0"]

FROM runtime AS service

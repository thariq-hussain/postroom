# Postroom: one image with the API, jobs, Telegram bot and the web UI.
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile
COPY server server
COPY web web
RUN pnpm --filter @postroom/web build && pnpm --filter @postroom/server build \
 && pnpm --filter @postroom/server deploy --prod --legacy /out \
 && cp -r server/dist server/drizzle server/assets /out/ \
 && cp -r web/dist /out/web-dist

FROM node:22-bookworm-slim
ENV NODE_ENV=production TZ=UTC PORT=8080 WEB_DIST=/app/web-dist MEDIA_DIR=/data/media BACKUP_DIR=/data/backups
# The nightly backup runs pg_dump here, and pg_dump must be at least as new as the database (postgres:16 in
# docker-compose.yml). Debian bookworm only ships the 15 client, so it comes from PostgreSQL's own apt repository.
# Keep PG_CLIENT in step with the database image's major version.
ARG PG_CLIENT=16
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl tini \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update && apt-get install -y --no-install-recommends postgresql-client-${PG_CLIENT} \
 && apt-get purge -y curl && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/* && mkdir -p /data/media /data/backups && chown -R node:node /data \
 && pg_dump --version | grep -q " ${PG_CLIENT}\."
WORKDIR /app
COPY --from=build --chown=node:node /out /app
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/postroom-entrypoint
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=40s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/postroom-entrypoint"]
CMD ["node", "dist/index.js"]

# VeloHood server image (M1). STAGING first. Nothing here is a secret: keys, certificates and database credentials are injected at run time (see deploy/staging.env.example).
# Base image: pin by DIGEST before the first real deployment (owner action: `docker buildx imagetools inspect node:22-bookworm-slim`, then replace the tag with tag@sha256:...). A tag can move.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

FROM node:22-bookworm-slim
ENV NODE_ENV=production HOST=127.0.0.1 PORT=8787
WORKDIR /app
COPY --from=deps --chown=root:root /app/node_modules ./node_modules
COPY --chown=root:root package.json ./
COPY --chown=root:root lib ./lib
COPY --chown=root:root scenario-gym ./scenario-gym
COPY --chown=root:root tools/start.mjs tools/bootstrap.mjs tools/db-migrate.mjs tools/healthcheck.mjs ./tools/
COPY --chown=root:root public/app ./public/app
# the application files are read-only for the runtime user; it can write nowhere (the data lives in PostgreSQL)
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["node", "tools/healthcheck.mjs"]
CMD ["node", "tools/start.mjs"]

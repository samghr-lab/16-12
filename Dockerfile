# VeloHood server image (M1). STAGING first. Nothing here is a secret: keys, certificates and database credentials are injected at run time (see deploy/staging.env.example).
# Base image pinned by DIGEST (read from the registry by the m1-image workflow on 2026-12-21). A tag can move; a digest cannot. Dependabot proposes updates as pull requests.
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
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

# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS base
WORKDIR /app
COPY package.json package-lock.json ./

FROM base AS build
RUN npm ci --no-audit --no-fund
COPY index.html tsconfig.json vite.config.mjs ./
COPY scripts/ ./scripts/
COPY public/ ./public/
COPY server/ ./server/
COPY src/ ./src/
RUN npm run build

FROM base AS dependencies
RUN npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund

FROM base AS production
ARG AERIS_VERSION
ARG AERIS_REVISION
ARG AERIS_SOURCE
LABEL org.opencontainers.image.version=$AERIS_VERSION \
      org.opencontainers.image.revision=$AERIS_REVISION \
      org.opencontainers.image.source=$AERIS_SOURCE
ENV NODE_ENV=production PORT=5173 AERIS_DATA_DIR=/var/lib/aeris
RUN mkdir -p /var/lib/aeris \
    && chown node:node /var/lib/aeris \
    && chmod 0700 /var/lib/aeris
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY LICENSE ./
USER node
# An existing volume can hide the mode and owner set by the image.
CMD ["sh", "-ec", "umask 077; test \"$(stat -c %u:%a /var/lib/aeris)\" = \"$(id -u):700\" || { echo 'Expected /var/lib/aeris owned by node with mode 0700' >&2; exit 1; }; exec node server/start.mjs"]

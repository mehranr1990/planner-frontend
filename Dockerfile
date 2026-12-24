# Production image for the Next.js web app (deployment only).
# Built by the backend repository's compose.yaml (service "web"). NEXT_PUBLIC_*
# values are inlined at build time; they are configuration, never secrets.
# The release currently deployed (compose passes its image tag); its hashed /_next/static files are
# retained in this image. Default = a bare node image, i.e. no previous release (see docs/p13-release-asset-retention.md).
ARG PREVIOUS_IMAGE=node:24.22.1-bookworm-slim
FROM ${PREVIOUS_IMAGE} AS previous

FROM node:24.22.1-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ARG NEXT_PUBLIC_API_MODE=live
ARG NEXT_PUBLIC_API_ORIGIN=
ARG NEXT_PUBLIC_ERASURE_POLICY_VERSION=
ARG NEXT_PUBLIC_APP_VERSION=
ENV NEXT_PUBLIC_API_MODE=$NEXT_PUBLIC_API_MODE \
  NEXT_PUBLIC_API_ORIGIN=$NEXT_PUBLIC_API_ORIGIN \
  NEXT_PUBLIC_ERASURE_POLICY_VERSION=$NEXT_PUBLIC_ERASURE_POLICY_VERSION \
  NEXT_PUBLIC_APP_VERSION=$NEXT_PUBLIC_APP_VERSION
RUN npm run build
# Local-first offline shell: precache manifest (must exist before `next start`), then keep the previous
# release static files. Order matters: the manifest is derived from this build only.
RUN node scripts/local-sw-manifest.mjs .next
RUN --mount=type=bind,from=previous,source=/,target=/previous,ro \
  node scripts/retain-release-assets.mjs --current .next --previous /previous/app/.next

FROM node:24.22.1-bookworm-slim AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000
CMD ["node", "node_modules/next/dist/bin/next", "start", "-H", "0.0.0.0", "-p", "3000"]

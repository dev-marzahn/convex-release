#   docker build -f images/Dockerfile --target combined -t convex-release .
#
# Targets (each published as its own tag):
#   combined          The default. The Convex backend plus the release
#                     entrypoint: an app's whole Dockerfile is `FROM` this, and
#                     its container runs the backend and applies the release
#                     on start.
#   combined-runtime  The same without the build step, for apps that write their
#                     own multi-stage Dockerfile.
#   oneshot           A small image that applies the release to a separate
#                     backend (CONVEX_URL) and exits.
#   oneshot-runtime   The same without the build step.
#
# The backend is pinned: the push format follows its version, so each
# convex-release release is tested against exactly one backend build. Convex
# tags backend images by commit; bump this, run `bun run e2e`, release.
ARG BACKEND_IMAGE=ghcr.io/convex/convex-backend:d1fcbeaf939502a23a0f4b7e9095a12e84866294
ARG NODE_IMAGE=node:24-trixie-slim

FROM --platform=$BUILDPLATFORM oven/bun:1.4.4 AS bun

FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS package
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /repo
COPY . .
RUN bun install --frozen-lockfile --filter @dev-marzahn/convex-release \
    && bun run --cwd packages/convex-release build

FROM ${BACKEND_IMAGE} AS backend

FROM ${BACKEND_IMAGE} AS combined-runtime
LABEL org.opencontainers.image.licenses="MPL-2.0 AND FSL-1.1-Apache-2.0"
COPY --from=package /repo/packages/convex-release/dist/image/entrypoint.mjs /convex/release.mjs
# Runs each predeploy check module; the entrypoint finds it next to itself.
COPY --from=package /repo/packages/convex-release/dist/predeploy-runner.mjs /convex/predeploy-runner.mjs
COPY packages/convex-release/package.json /convex/release-package.json
COPY images/onbuild.sh /convex/onbuild.sh
ENTRYPOINT ["node", "/convex/release.mjs"]
HEALTHCHECK --interval=5s --start-period=10s --retries=1000000 CMD test -f /tmp/convex-ready
ONBUILD ENV CONVEX_RELEASE_IMAGE_VERSION=$APP_VERSION
ONBUILD ENV APP_VERSION=
ONBUILD LABEL org.opencontainers.image.version=

FROM combined-runtime AS combined
ONBUILD ENV CONVEX_RELEASE_IMAGE_VERSION=$APP_VERSION
# Runs in the app's build. The app's source is mounted for this step only, so
# neither it nor node_modules ends up in the app image: just /convex/app.
ONBUILD RUN --mount=type=bind,target=/convex/src,rw \
    --mount=type=bind,from=oven/bun:1.4.4,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
    --mount=type=bind,from=node:24-trixie-slim,source=/usr/local/lib/node_modules/corepack,target=/opt/corepack \
    --mount=type=cache,target=/root/.bun/install/cache \
    --mount=type=cache,target=/root/.npm \
    --mount=type=cache,target=/root/.cache/node/corepack \
    --mount=type=cache,target=/root/.local/share/pnpm/store \
    /convex/onbuild.sh
ONBUILD ENV APP_VERSION=
ONBUILD LABEL org.opencontainers.image.version=

FROM ${NODE_IMAGE} AS oneshot-runtime
LABEL org.opencontainers.image.licenses="MPL-2.0 AND FSL-1.1-Apache-2.0"
# Derives the admin key from the backend's INSTANCE_NAME and INSTANCE_SECRET.
COPY --from=backend /convex/generate_key /convex/generate_key
COPY --from=package /repo/packages/convex-release/dist/image/entrypoint.mjs /convex/release.mjs
COPY --from=package /repo/packages/convex-release/dist/predeploy-runner.mjs /convex/predeploy-runner.mjs
COPY packages/convex-release/package.json /convex/release-package.json
COPY images/onbuild.sh /convex/onbuild.sh
WORKDIR /convex
ENTRYPOINT ["node", "/convex/release.mjs"]
ONBUILD ENV CONVEX_RELEASE_IMAGE_VERSION=$APP_VERSION
ONBUILD ENV APP_VERSION=
ONBUILD LABEL org.opencontainers.image.version=

FROM oneshot-runtime AS oneshot
ONBUILD ENV CONVEX_RELEASE_IMAGE_VERSION=$APP_VERSION
ONBUILD RUN --mount=type=bind,target=/convex/src,rw \
    --mount=type=bind,from=oven/bun:1.4.4,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
    --mount=type=bind,from=node:24-trixie-slim,source=/usr/local/lib/node_modules/corepack,target=/opt/corepack \
    --mount=type=cache,target=/root/.bun/install/cache \
    --mount=type=cache,target=/root/.npm \
    --mount=type=cache,target=/root/.cache/node/corepack \
    --mount=type=cache,target=/root/.local/share/pnpm/store \
    /convex/onbuild.sh
ONBUILD ENV APP_VERSION=
ONBUILD LABEL org.opencontainers.image.version=

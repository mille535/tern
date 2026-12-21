# Tern's image (spec: Images). Target `tern` is the agent; `tern-runner` comes in M5.
# Build: podman build --format docker --target tern -t tern .
# (--format docker keeps the HEALTHCHECK; Podman drops it from OCI images.)
ARG NODE_IMAGE=docker.io/library/node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

# Compiles once on the build machine: Tern has no native modules, so the same
# JavaScript runs on every target architecture.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build \
 && npm ci --omit=dev --ignore-scripts \
 && npm cache clean --force

FROM ${NODE_IMAGE} AS tern
ARG TARGETARCH
ARG LANDRUN_VERSION=v0.2.0
# From the release's SHA256SUMS; the build also has a GitHub build-provenance attestation.
ARG LANDRUN_SHA256_AMD64=2738aa171a83246d98a24ef8afa756512b1f013b6ca7dcc95313276f8d41a8d6
ARG LANDRUN_SHA256_ARM64=0f6a0b4c885b50edb37dc0f8479f22cb0c2a3f6eb8d0b44e7db22faa35006cfb

# Tern needs no package manager at run time: drop the base image's npm, corepack
# and yarn, and the dependencies they bundle.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg

# The tool runtime, and openssh-client for runners.
RUN apt-get update \
 && apt-get install -y --no-install-recommends bash ca-certificates curl git jq openssh-client python3 ripgrep \
 && rm -rf /var/lib/apt/lists/*

RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) sum="$LANDRUN_SHA256_AMD64" ;; \
      arm64) sum="$LANDRUN_SHA256_ARM64" ;; \
      *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /usr/local/bin/landrun \
      "https://github.com/Zouuup/landrun/releases/download/${LANDRUN_VERSION}/landrun-linux-${TARGETARCH}"; \
    echo "${sum}  /usr/local/bin/landrun" | sha256sum -c -; \
    chmod 0755 /usr/local/bin/landrun

WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

# Writable paths are the two volumes and a /tmp tmpfs, so the root can be read-only.
RUN mkdir -p /data /workspaces && chown 10001:10001 /data /workspaces
VOLUME ["/data", "/workspaces"]
ENV NODE_ENV=production HOME=/tmp
USER 10001:10001

# Podman keeps it only in Docker-format images (--format docker; releases are
# pushed that way). compose.yaml and the Quadlet unit declare the same check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["curl", "-fsS", "-o", "/dev/null", "http://127.0.0.1:8090/healthz"]
ENTRYPOINT ["node", "/app/dist/bin/tern.js"]
CMD ["start", "--config", "/config/tern.yaml"]

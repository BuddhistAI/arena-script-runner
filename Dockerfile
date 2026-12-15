# The donor image ships sandbox-shim, which Files (@cloudflare/sandbox) runs
# in the container. Keep its tag equal to the installed @cloudflare/sandbox version.
ARG SANDBOX_TOOLS_IMAGE=docker.io/cloudflare/sandbox:1.0.3
FROM ${SANDBOX_TOOLS_IMAGE} AS sandbox-tools

# Debian with Node.js 24; add Python 3 and bash for skill scripts.
# The container has no internet when it runs, so every package a script may
# use must be installed here.
FROM node:24-trixie-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 bash coreutils \
    && rm -rf /var/lib/apt/lists/*
COPY --from=sandbox-tools /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
RUN mkdir -p /workspace
CMD ["sleep", "infinity"]

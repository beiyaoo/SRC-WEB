FROM node:24.22.1-bookworm-slim@sha256:1681862882da07ee5476fee047bcf34138833f1df42633bb25bcb0f438d5bf3d
RUN sed -i 's|deb.debian.org|mirrors.ustc.edu.cn|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::ForceIPv4=true -o Acquire::Retries=3 -o Acquire::http::Timeout=30 update \
    && apt-get -o Acquire::ForceIPv4=true -o Acquire::Retries=3 -o Acquire::http::Timeout=30 install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY forge/install.mjs forge/release.json /opt/src-forge/
RUN node /opt/src-forge/install.mjs /usr/local/bin/gitea
WORKDIR /opt/src-dependencies
COPY registration/package.json registration/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && mkdir -p /app/registration/node_modules
RUN npm install --prefix /opt/src-build --save-exact --no-audit --no-fund esbuild@0.28.2 \
    && /opt/src-build/node_modules/.bin/esbuild --version
ENV NODE_ENV=production SRC_NO_BROWSER=1 SRC_ESBUILD=/opt/src-build/node_modules/.bin/esbuild SRC_GITEA_BINARY=/usr/local/bin/gitea
WORKDIR /app
USER node
CMD ["bash", "deploy/container-entry.sh"]

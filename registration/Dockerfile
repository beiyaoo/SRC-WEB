FROM node:24.22.1-bookworm-slim@sha256:1681862882da07ee5476fee047bcf34138833f1df42633bb25bcb0f438d5bf3d
ENV NODE_ENV=production HOST=0.0.0.0 PORT=5175 DATA_DIR=/app/data
WORKDIR /app
COPY --chown=node:node package.json package-lock.json server.mjs ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY --chown=node:node lib ./lib
COPY --chown=node:node public ./public
COPY --chown=node:node .protected-assets ./.protected-assets
COPY --chown=node:node scripts ./scripts
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 5175
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD node -e "fetch('http://127.0.0.1:5175/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]

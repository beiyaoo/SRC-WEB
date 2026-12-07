FROM node:24.22.1-bookworm-slim@sha256:1681862882da07ee5476fee047bcf34138833f1df42633bb25bcb0f438d5bf3d

ENV NODE_ENV=production HOST=0.0.0.0 PORT=5173 SRC_STATE_DIR=/state
WORKDIR /app
COPY server.js package.json ./
COPY lib ./lib
COPY public ./public
COPY .protected-assets ./.protected-assets
COPY tools/build-pages.js ./tools/build-pages.js
USER node
EXPOSE 5173
HEALTHCHECK --interval=30s --timeout=6s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:5173/api/health',{signal:AbortSignal.timeout(5000)}).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "server.js"]

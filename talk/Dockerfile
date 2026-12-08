# Where Docker Hub is blocked, build with a mirror:
#   docker compose build --build-arg NODE_IMAGE=docker.arvancloud.ir/library/node:22-alpine talk
ARG NODE_IMAGE=node:22-alpine
FROM ${NODE_IMAGE}

LABEL org.opencontainers.image.source="https://github.com/229amini/sellerdesk" \
      org.opencontainers.image.description="Sends SellerDesk's order chat messages through TalkJS" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server.mjs ./

USER node
EXPOSE 8790
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD wget -q -O /dev/null http://127.0.0.1:8790/healthz || exit 1
CMD ["node", "server.mjs"]

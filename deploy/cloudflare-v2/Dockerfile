# Proof of concept v2: the Marafiq API and its ClamAV scanner in ONE container, for
# Cloudflare Containers (deploy/cloudflare-v2/README.md). Build from the repo root:
#   docker build --platform linux/amd64 -f deploy/cloudflare-v2/Dockerfile -t marafiq-api .
# Cloudflare requires linux/amd64 images.

# --- build: install, compile shared + api, keep runtime dependencies only ---
FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV MONGOMS_DISABLE_POSTINSTALL=1
COPY . .
RUN npm ci \
  && npm run build -w @marafiq/shared \
  && npm run build -w @marafiq/api \
  && rm -rf node_modules \
  && npm ci --omit=dev --workspace @marafiq/api --workspace @marafiq/shared

# --- runtime: Node 22 + clamd + freshclam ---
FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates clamav-daemon clamav-freshclam \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/package.json ./packages/shared/
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/apps/api/package.json ./apps/api/
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/assets ./apps/api/assets
COPY deploy/cloudflare-v2/clamd.conf /etc/clamav/clamd.conf
COPY deploy/cloudflare-v2/start.sh /usr/local/bin/start.sh
RUN chmod +x /usr/local/bin/start.sh \
  && mkdir -p /var/run/clamav /var/lib/clamav \
  && chown -R clamav:clamav /var/run/clamav /var/lib/clamav

# clamd listens on 127.0.0.1 only; the API reaches it at CLAMAV_HOST=127.0.0.1.
# The API must listen on all interfaces for the Worker to reach it: it does in production
# (apps/api/src/server.ts binds to 127.0.0.1 only when NODE_ENV is "development").
ENV CLAMAV_HOST=127.0.0.1 CLAMAV_PORT=3310 PORT=4000
EXPOSE 4000
CMD ["/usr/local/bin/start.sh"]

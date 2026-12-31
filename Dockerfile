# Single-container SyncStream (Oracle Always Free / any VPS / home server).
# Serves the built frontend + API from one port, with data on a volume.
# In this mode you can skip R2/Turso entirely: movies live on the volume.
FROM node:22-alpine AS client-build
WORKDIR /build/client
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=4000 \
    DATA_DIR=/data \
    UPLOAD_DIR=/data/uploads \
    LOCAL_VIDEOS_DIR=/data/local-videos
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server/ ./
COPY --from=client-build /build/client/dist ./public
RUN mkdir -p /data/uploads /data/local-videos && chown -R node:node /data /app
USER node
VOLUME ["/data"]
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD wget -qO- http://127.0.0.1:4000/api/health || exit 1
CMD ["node", "src/index.js"]

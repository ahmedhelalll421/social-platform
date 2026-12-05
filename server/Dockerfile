# Server image — Node 24, production, non-root, slim.
# ffmpeg is installed (video transcoding needs the binary on PATH).
# Build tools (python3/make/g++) are installed only to compile native deps
# (better-sqlite3, bcrypt) and removed again before the final layer.
FROM node:24-bookworm-slim

ENV NODE_ENV=production

# ffmpeg (transcode) + build tools (native modules). No cache lists left behind.
RUN apt-get update -qq \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ffmpeg python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app/server

# Install production deps first (layer cache). postinstall runs `prisma generate`.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
  && apt-get update -qq \
  && DEBIAN_FRONTEND=noninteractive apt-get purge -y python3 make g++ \
  && DEBIAN_FRONTEND=noninteractive apt-get autoremove -y \
  && rm -rf /var/lib/apt/lists/* /root/.npm

# App code. .env is NOT copied — config comes from compose env_file/environment.
COPY src/ ./src/
COPY prisma/ ./prisma/

# Runtime dirs (uploads + legacy SQLite data path), owned by the app user.
RUN mkdir -p /app/uploads /app/server/data \
  && chown -R node:node /app

USER node

EXPOSE 4000

HEALTHCHECK --interval=10s --timeout=5s --retries=5 --start-period=40s \
  CMD node -e "fetch('http://127.0.0.1:4000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]

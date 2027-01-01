FROM node:22-bookworm-slim

# Build tools in case sqlite3 needs to compile instead of using a prebuilt binary
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV DATA_DIR=/data
ENV UPLOAD_DIR=/data/uploads

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .
RUN mkdir -p /data/uploads

EXPOSE 3000
CMD ["npm", "start"]

FROM node:22-alpine AS builder

WORKDIR /app

RUN apk add --no-cache python3 make g++ && npm install -g pnpm

COPY package.json pnpm-lock.yaml ./

RUN pnpm install --frozen-lockfile --dangerously-allow-all-builds

COPY . .

RUN pnpm run build

FROM node:22-alpine

WORKDIR /app

RUN apk add --no-cache python3 make g++ && npm install -g pnpm

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod --dangerously-allow-all-builds

COPY --from=builder /app/dist/core ./dist/core
COPY --from=builder /app/dist/server ./dist/server

ENV DB_PATH=/data/

RUN mkdir -p /data

EXPOSE 3000

CMD ["node", "dist/server/index.js"]

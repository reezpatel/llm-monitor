FROM node:22-alpine AS builder

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@latest --activate

COPY package.json pnpm-lock.yaml ./

RUN pnpm install --frozen-lockfile

COPY . .

RUN pnpm run build

FROM node:22-alpine

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@latest --activate

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod

COPY --from=builder /app/dist/core ./dist/core
COPY --from=builder /app/dist/server ./dist/server

ENV DB_PATH=/data/
ENV PORT=3000
ENV HOST=0.0.0.0

RUN mkdir -p /data

EXPOSE 3000

CMD ["node", "dist/server/index.js"]

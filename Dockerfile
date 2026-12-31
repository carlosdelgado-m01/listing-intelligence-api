FROM node:24-alpine AS base
# Prisma engines need OpenSSL on Alpine.
RUN apk add --no-cache openssl
WORKDIR /app

FROM base AS build
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY prisma ./prisma
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build

FROM base AS runtime
ENV NODE_ENV=production
# The full node_modules is kept because the entrypoint needs the Prisma CLI.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY prisma ./prisma
COPY docker/entrypoint.sh ./docker/entrypoint.sh
USER node
EXPOSE 3000
ENTRYPOINT ["sh", "docker/entrypoint.sh"]

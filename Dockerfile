FROM node:22-alpine AS builder
WORKDIR /app
RUN npm install -g pnpm@11 --registry=https://registry.npmmirror.com && \
    pnpm config set registry https://registry.npmmirror.com
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile || pnpm install
COPY . .
RUN pnpm build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=7860
RUN addgroup -S appgroup && adduser -S appuser -G appgroup && \
    mkdir -p /app/data && chown -R appuser:appgroup /app
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server ./server
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
USER appuser
EXPOSE 7860
CMD ["node", "server/index.mjs"]

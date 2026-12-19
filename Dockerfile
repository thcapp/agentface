# Build the element and face packs here, so the image never depends on local build output.
FROM oven/bun:1.3.11-alpine AS build
WORKDIR /app
COPY package.json bun.lock tsconfig*.json ./
COPY packages/ packages/
COPY faces/ faces/
COPY scripts/build-element.ts scripts/stage-public.ts scripts/
RUN bun install --frozen-lockfile --ignore-scripts && bun run build:element && bun run build:server

# The server itself has no runtime dependencies.
FROM oven/bun:1.3.11-alpine
WORKDIR /app
COPY --from=build /app/packages/server/package.json packages/server/
COPY --from=build /app/packages/server/src/ packages/server/src/
COPY --from=build /app/packages/server/public/ packages/server/public/

# A container must listen on every interface to be reachable at all, so the relay
# refuses to start without FACE_API_KEY. Publish it as 127.0.0.1:9999:9999 to keep it local.
ENV FACE_HOST=0.0.0.0
EXPOSE 9999

HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget -q --spider http://127.0.0.1:9999/health || exit 1

USER bun
CMD ["bun", "packages/server/src/index.ts"]

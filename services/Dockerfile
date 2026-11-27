FROM node:22-alpine

WORKDIR /app

ARG SERVICE
ENV SERVICE=${SERVICE}
ENV NODE_ENV=production

COPY . .
RUN test -n "$SERVICE" \
  && npm ci --omit=dev --workspace "services/$SERVICE" --include-workspace-root=false \
  && chown -R node:node /app

USER node
EXPOSE 4000
CMD ["sh", "-c", "node services/${SERVICE}/src/index.js"]

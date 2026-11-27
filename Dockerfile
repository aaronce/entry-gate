# No runtime dependencies: Node runs the TypeScript sources directly (type stripping).
FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY src ./src
ENV NODE_ENV=production PORT=8787
EXPOSE 8787
USER node
CMD ["node", "src/server.ts"]

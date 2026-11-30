FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npx tsc && npm prune --omit=dev
ENV MCP_TRANSPORT=http PORT=8787 STOREPULSE_DATA_DIR=/data
EXPOSE 8787
CMD ["node", "dist/index.js"]

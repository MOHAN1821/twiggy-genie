# Optional container build (API + MCP + frontend in one image)
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --include=dev
COPY frontend/package*.json frontend/
RUN npm --prefix frontend ci --include=dev
COPY . .
RUN npm --prefix frontend run build && npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY --from=build /app/frontend/dist ./frontend/dist
EXPOSE 5000
CMD ["node", "dist/backend/src/index.js"]

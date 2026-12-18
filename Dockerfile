# Production container for the Glacetor BMS web app and its same-origin API.
FROM node:24-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
# The checked-in lockfile is currently behind package.json; npm install reconciles it.
# --legacy-peer-deps is required by the repository's Vite 8 / esbuild peer ranges.
RUN npm install --legacy-peer-deps --no-audit --no-fund

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080

USER node
CMD ["./node_modules/.bin/tsx", "server.ts"]

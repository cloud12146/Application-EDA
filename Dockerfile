# Production container for the Glacetor BMS web app and its same-origin API.
# Deploy this service to Cloud Run; it serves the Vite build and Express routes.
FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080

# tsx is installed from the lockfile and runs the existing TypeScript Express entrypoint.
USER node
CMD ["./node_modules/.bin/tsx", "server.ts"]

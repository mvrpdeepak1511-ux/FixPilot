FROM node:22-bookworm-slim

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev && npx playwright install chromium --with-deps

COPY backend ./backend
COPY frontend ./frontend
COPY storage ./storage

EXPOSE 3000

CMD ["node", "backend/server.js"]

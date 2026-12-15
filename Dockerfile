# Backend Canales + app web + portal (Azure Container Apps)
# Toda la configuración llega por variables de entorno; la imagen no incluye .env ni credenciales.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY backend/src backend/src
COPY web web

EXPOSE 3000
USER node
CMD ["node", "backend/src/server.js"]

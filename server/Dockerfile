FROM node:22-bookworm-slim

# openssl: Prisma engine. tesseract + poppler: on-device OCR for scanned resumes.
RUN apt-get update -y \
 && apt-get install -y --no-install-recommends openssl ca-certificates tesseract-ocr tesseract-ocr-eng poppler-utils \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY prisma ./prisma/
RUN npx prisma generate

COPY . .

# OCR runs native binaries on uploaded files, so never as root.
RUN mkdir -p uploads && chown node:node uploads
USER node

EXPOSE 5000

# Migrations are a release step (npm run db:deploy), not a boot step.
CMD ["node", "index.js"]

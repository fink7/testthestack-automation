# syntax=docker/dockerfile:1
# The worker as it runs on the server: Node 24 runs the TypeScript directly, Chromium reads the pricing pages.
FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

COPY package.json package-lock.json ./
# Only on a build computer whose antivirus inspects HTTPS: docker build --secret id=ca,src=certs/local-ca.pem
# The certificate is used for this step only and is not stored in the image.
RUN --mount=type=secret,id=ca,required=false \
    NODE_EXTRA_CA_CERTS=/run/secrets/ca npm ci --omit=dev \
 && NODE_EXTRA_CA_CERTS=/run/secrets/ca npx playwright install --with-deps chromium \
 && rm -rf /root/.npm /var/lib/apt/lists/*

COPY src ./src
COPY db ./db
COPY prompts ./prompts
COPY config ./config
# probe.ts writes page text here (useful once on a new server, see deploy/README.md).
RUN mkdir data && chown node data

# Listens inside the Docker network only; compose publishes no port for it.
ENV WORKER_HOST=0.0.0.0 WORKER_PORT=8787
USER node
CMD ["node", "src/server.ts"]

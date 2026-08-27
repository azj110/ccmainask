# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json tsconfig.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/api/tsconfig.json apps/api/tsconfig.json
COPY packages/auth/package.json packages/auth/package.json
COPY packages/auth/tsconfig.json packages/auth/tsconfig.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/contracts/tsconfig.json packages/contracts/tsconfig.json
COPY packages/data/package.json packages/data/package.json
COPY packages/data/tsconfig.json packages/data/tsconfig.json
COPY packages/governance/package.json packages/governance/package.json
COPY packages/governance/tsconfig.json packages/governance/tsconfig.json
COPY packages/runtime/package.json packages/runtime/package.json
COPY packages/runtime/tsconfig.json packages/runtime/tsconfig.json
RUN npm ci --ignore-scripts --no-audit

COPY apps/api/src apps/api/src
COPY packages/auth/src packages/auth/src
COPY packages/contracts/src packages/contracts/src
COPY packages/data/src packages/data/src
COPY packages/governance/src packages/governance/src
COPY packages/runtime/src packages/runtime/src
RUN npx tsc -b packages/contracts packages/auth packages/data packages/governance packages/runtime apps/api

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
ENV PORT=3000
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY packages/auth/package.json packages/auth/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/data/package.json packages/data/package.json
COPY packages/governance/package.json packages/governance/package.json
COPY packages/runtime/package.json packages/runtime/package.json
RUN npm ci --omit=dev --ignore-scripts --no-audit --workspace apps/api --workspace packages/auth --workspace packages/contracts --workspace packages/data --workspace packages/governance --workspace packages/runtime --include-workspace-root=false && npm cache clean --force

COPY --from=build --chown=node:node /app/apps/api/dist apps/api/dist
COPY --from=build --chown=node:node /app/apps/api/package.json apps/api/package.json
COPY --from=build --chown=node:node /app/packages/auth/dist packages/auth/dist
COPY --from=build --chown=node:node /app/packages/auth/package.json packages/auth/package.json
COPY --from=build --chown=node:node /app/packages/contracts/dist packages/contracts/dist
COPY --from=build --chown=node:node /app/packages/contracts/package.json packages/contracts/package.json
COPY --from=build --chown=node:node /app/packages/data/dist packages/data/dist
COPY --from=build --chown=node:node /app/packages/data/package.json packages/data/package.json
COPY --from=build --chown=node:node /app/packages/governance/dist packages/governance/dist
COPY --from=build --chown=node:node /app/packages/governance/package.json packages/governance/package.json
COPY --from=build --chown=node:node /app/packages/runtime/dist packages/runtime/dist
COPY --from=build --chown=node:node /app/packages/runtime/package.json packages/runtime/package.json

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["node", "-e", "const http=require('node:http');const req=http.get({host:'127.0.0.1',port:process.env.PORT||3000,path:'/ready',timeout:4000},res=>process.exit(res.statusCode===200?0:1));req.on('error',()=>process.exit(1));req.on('timeout',()=>{req.destroy();process.exit(1);});"]
CMD ["node", "apps/api/dist/server.js"]

# 监控平台「简控」镜像：零运行时依赖，仅需 Node 18+
FROM node:20-alpine

WORKDIR /app

ENV NODE_ENV=production \
    PORT=8080 \
    TZ=Asia/Shanghai

# 项目零依赖，无需 npm install
COPY package.json ./
COPY server.js ./
COPY lib ./lib
COPY public ./public
COPY deploy/import-config.js ./deploy/import-config.js
COPY deploy/init-admin.js ./deploy/init-admin.js

# 运行期配置目录（由环境变量或挂载卷提供）
RUN mkdir -p config

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]

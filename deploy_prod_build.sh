#!/bin/bash
set -e

PROJECT_NAME="kbimage"
TAG=$(date +%Y%m%d%H%M%S)
REGISTRY="crpi-66i7952lnkvwys0y.cn-heyuan.personal.cr.aliyuncs.com/mobi-ring"
REMOTE_TEMP="/tmp/kbimage-build"
REMOTE_PROJ="/opt/keepbuild/projects/${PROJECT_NAME}"

echo "Building frontend locally..."
cd frontend && npm install --legacy-peer-deps && npm run build
cd ..

echo "Syncing source to prod..."
ssh prod "rm -rf ${REMOTE_TEMP} && mkdir -p ${REMOTE_TEMP}"
tar cz --exclude node_modules --exclude .git --exclude image . | ssh prod "tar xz -C ${REMOTE_TEMP}"

echo "Building images on prod..."
ssh prod "cd ${REMOTE_TEMP} && \
    docker build -t ${REGISTRY}/${PROJECT_NAME}-backend:${TAG} ./backend"
ssh prod "cd ${REMOTE_TEMP} && \
    docker build -f frontend/Dockerfile.prod -t ${REGISTRY}/${PROJECT_NAME}-frontend:${TAG} ./frontend"

echo "Pushing images to ACR from prod..."
ssh prod "docker push ${REGISTRY}/${PROJECT_NAME}-backend:${TAG} && docker push ${REGISTRY}/${PROJECT_NAME}-frontend:${TAG}"

echo "Updating production deployment..."
ssh prod "cd ${REMOTE_PROJ} && \
    mkdir -p models && \
    if ! grep -q './models:/app/models' docker-compose.yml; then sed -i '/- \.\/uploads:\/app\/uploads/a\      - ./models:/app/models' docker-compose.yml; fi && \
    sed -i \"s|image: .*/${PROJECT_NAME}-backend:.*|image: ${REGISTRY}/${PROJECT_NAME}-backend:${TAG}|\" docker-compose.yml && \
    sed -i \"s|image: .*/${PROJECT_NAME}-frontend:.*|image: ${REGISTRY}/${PROJECT_NAME}-frontend:${TAG}|\" docker-compose.yml && \
    docker compose up -d"

echo "Deployment complete! Tag: ${TAG}"

# Build stage for Go
FROM golang:1.23-bookworm AS go-builder
RUN set -eux; \
    if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
      sed -i 's|http://deb.debian.org/debian|https://mirrors.aliyun.com/debian|g; s|http://security.debian.org/debian-security|https://mirrors.aliyun.com/debian-security|g' /etc/apt/sources.list.d/debian.sources; \
    fi; \
    apt-get update; \
    apt-get install -y --no-install-recommends build-essential ca-certificates git libvips-dev pkg-config; \
    rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV GOPROXY=https://mirrors.aliyun.com/goproxy/,direct
COPY . .
RUN go mod tidy
RUN CGO_ENABLED=1 GOOS=linux go build -o main .

# Run stage
FROM python:3.11-slim-bookworm
RUN set -eux; \
    if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
      sed -i 's|http://deb.debian.org/debian|https://mirrors.aliyun.com/debian|g; s|http://security.debian.org/debian-security|https://mirrors.aliyun.com/debian-security|g' /etc/apt/sources.list.d/debian.sources; \
    fi; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      ca-certificates ffmpeg libavif-bin libglib2.0-0 libgomp1 libheif1 libjpeg62-turbo libstdc++6 \
      libvips42 libvips-tools pngquant; \
    rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple/ \
    PIP_TRUSTED_HOST=mirrors.aliyun.com \
    REMBG_PYTHON=/opt/rembg-venv/bin/python \
    DAEMON_SCRIPT=/app/rembg_daemon.py \
    U2NET_HOME=/app/models \
    OMP_NUM_THREADS=2
RUN python -m venv /opt/rembg-venv \
    && /opt/rembg-venv/bin/pip install --no-cache-dir --upgrade pip \
    && /opt/rembg-venv/bin/pip install --no-cache-dir "rembg[cpu]==2.0.76" pillow-heif
COPY --from=go-builder /app/main /app/main
COPY rembg_daemon.py /app/rembg_daemon.py
COPY aspect_worker.py /app/aspect_worker.py
RUN mkdir -p /app/uploads /app/data /app/models \
    && chmod 755 /app/rembg_daemon.py /app/aspect_worker.py
EXPOSE 8080
CMD ["./main"]

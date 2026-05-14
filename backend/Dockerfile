# Build stage for Go
FROM golang:alpine AS go-builder
RUN sed -i 's/dl-cdn.alpinelinux.org/mirrors.aliyun.com/g' /etc/apk/repositories
RUN apk add --no-cache build-base pkgconfig git vips-dev
WORKDIR /app
ENV GOPROXY=https://mirrors.aliyun.com/goproxy/,direct
COPY . .
RUN go mod tidy
RUN CGO_ENABLED=1 GOOS=linux go build -o main .

# Run stage
FROM alpine:latest
RUN sed -i 's/dl-cdn.alpinelinux.org/mirrors.aliyun.com/g' /etc/apk/repositories
RUN apk add --no-cache vips-dev ca-certificates libc6-compat libstdc++ \
    oxipng libwebp-tools libavif-apps libjpeg-turbo-utils vips-tools ffmpeg pngquant
WORKDIR /app
COPY --from=go-builder /app/main /app/main
EXPOSE 6138
CMD ["./main"]

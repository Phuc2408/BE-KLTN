# syntax=docker/dockerfile:1
# MinIO no longer publishes container images (quay.io/minio/* and minio/* are gone),
# so compose.yaml builds the releases pinned below from the official source.
# Produces one image with both `minio` (server) and `mc` (client) for minio-init.

FROM golang:1.24-alpine AS build
RUN apk add --no-cache git
ARG MINIO_RELEASE=RELEASE.2025-07-23T15-54-02Z
ARG MC_RELEASE=RELEASE.2025-08-13T08-35-41Z
ENV CGO_ENABLED=0 GOTOOLCHAIN=auto
WORKDIR /src

# gen-ldflags.go takes the release time (RFC3339) and stamps the binary version,
# matching the upstream Makefile's release build.
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    git clone --quiet --depth 1 --branch "$MINIO_RELEASE" https://github.com/minio/minio.git minio \
 && cd minio \
 && ts=$(echo "$MINIO_RELEASE" | sed -E 's/^RELEASE\.//; s/T([0-9]+)-([0-9]+)-([0-9]+)Z$/T\1:\2:\3Z/') \
 && go build -tags kqueue -trimpath -ldflags "$(MINIO_RELEASE=RELEASE go run buildscripts/gen-ldflags.go "$ts")" -o /out/minio .

RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    git clone --quiet --depth 1 --branch "$MC_RELEASE" https://github.com/minio/mc.git mc \
 && cd mc \
 && ts=$(echo "$MC_RELEASE" | sed -E 's/^RELEASE\.//; s/T([0-9]+)-([0-9]+)-([0-9]+)Z$/T\1:\2:\3Z/') \
 && go build -tags kqueue -trimpath -ldflags "$(MC_RELEASE=RELEASE go run buildscripts/gen-ldflags.go "$ts")" -o /out/mc .

FROM alpine:3.22
# curl: compose healthcheck; sh: minio-init's `/bin/sh -c` entrypoint.
RUN apk add --no-cache ca-certificates curl
COPY --from=build /out/minio /out/mc /usr/bin/
EXPOSE 9000 9001
ENTRYPOINT ["minio"]

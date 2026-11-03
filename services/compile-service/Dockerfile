# Build both binaries with the Go toolchain.
FROM golang:1.27.1-bookworm@sha256:648f440f42a0958804efb24df176f806f9d353b41f1c0627f666428e40310f6b AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
COPY migrations ./migrations
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/compile-api ./cmd/api \
 && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/compile-worker ./cmd/worker

# TeX Live 2026, full scheme without documentation, pinned by digest
# (texlive/texlive:latest-full as of 2026-09-13). One image runs both commands.
FROM texlive/texlive:latest-full@sha256:6530544393bd37b4aec8801292231ff61599aca43a04571306479a21591e87dd
ENV TEXMFVAR=/var/cache/texmf
# Invalidate per-project format caches when the immutable TeX distribution changes.
ENV COMPILE_TEX_CACHE_VERSION=texlive-6530544393bd37b4aec8801292231ff61599aca43a04571306479a21591e87dd
# Font caches are built once here, so the first xelatex or lualatex compile is not slow.
RUN useradd --create-home --uid 10001 compile \
 && mkdir -p /work "$TEXMFVAR" \
 && fc-cache -f \
 && (luaotfload-tool --update || true) \
 && chown -R compile:compile /work "$TEXMFVAR"
COPY --from=build /out/ /usr/local/bin/
USER compile
WORKDIR /work
# Biber's packaged Perl runtime is extracted once under the same UID/HOME as jobs.
RUN HOME=/tmp biber --version
EXPOSE 3003
CMD ["compile-api"]

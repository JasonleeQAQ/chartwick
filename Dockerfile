# syntax=docker/dockerfile:1
# Builds Chartwick from a clone: docker compose up -d --build (see compose.yaml).
# deploy/Dockerfile is another one: it packs a binary that `make dist` has made.

# The page. It is the same for every platform, so it is built once, on the machine's own.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# The program: Go builds for the other platform by itself, nothing is emulated.
FROM --platform=$BUILDPLATFORM golang:1.27.5-bookworm AS server
WORKDIR /src
COPY server/go.mod server/go.sum server/
COPY upstream/work/go.mod upstream/work/go.sum upstream/work/
RUN cd server && go mod download
COPY Makefile ./
COPY seed/ seed/
COPY upstream/work/ upstream/work/
COPY server/ server/
COPY --from=web /src/web/dist/ server/web-dist/
ARG TARGETOS TARGETARCH
# Empty: the version in the Makefile, which an empty variable of that name would hide
ARG VERSION=
RUN v="$VERSION"; unset VERSION; GOOS=$TARGETOS GOARCH=$TARGETARCH make server ${v:+VERSION=$v} \
	&& mkdir -m 0700 /empty

FROM alpine:3.25
COPY --from=server /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=server /src/bin/chartwick /usr/local/bin/chartwick
COPY LICENSE NOTICE /usr/share/licenses/chartwick/
COPY upstream/LICENSE upstream/licenses/ /usr/share/licenses/chartwick/upstream/
# A new volume takes over the owner and the mode of this folder.
COPY --from=server --chown=10001:10001 /empty/ /data/
# Inside the container it has to listen on all addresses; compose.yaml opens the port on 127.0.0.1 only.
ENV CHARTWICK_LISTEN=0.0.0.0:8787 CHARTWICK_DATA=/data
USER 10001:10001
WORKDIR /data
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["chartwick", "-healthcheck"]
ENTRYPOINT ["chartwick"]

# Stage 1: wireproxy, a tiny WireGuard client that exposes a local SOCKS5 proxy. It is used
# only when you give the container a Cloudflare WARP profile (see entrypoint.sh), so
# YouTube sees a Cloudflare IP instead of Render's datacenter IP. Built from source
# because the project publishes no prebuilt binaries to pin. If this stage ever fails
# to build, Render keeps your previous deploy running.
FROM golang:1 AS wireproxy
ARG WIREPROXY_VERSION=v1.1.2
RUN CGO_ENABLED=0 go install -trimpath -ldflags="-s -w" \
      "github.com/windtf/wireproxy/cmd/wireproxy@${WIREPROXY_VERSION}"

# Stage 2: Lavalink v4 + youtube-source plugin, sized for Render's Free instance (512 MB RAM).
# Glibc base image (not Alpine): Lavalink 4.2+ ships native DAVE libraries for glibc.
FROM eclipse-temurin:21-jre

ARG LAVALINK_VERSION=4.2.2

# nginx: public port + health endpoints; gettext-base: envsubst; curl: build-time
# download and the WARP tunnel check in entrypoint.sh (kept in the image on purpose)
RUN apt-get update \
 && apt-get install -y --no-install-recommends nginx-light gettext-base curl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --home-dir /opt/Lavalink --shell /usr/sbin/nologin lavalink

WORKDIR /opt/Lavalink

# Lavalink.jar is baked into the image. The youtube-source plugin is NOT: Lavalink
# downloads it from maven.lavalink.dev at startup, as declared in application.yml.
RUN mkdir -p plugins logs \
 && curl -fsSL -o Lavalink.jar \
      "https://github.com/lavalink-devs/Lavalink/releases/download/${LAVALINK_VERSION}/Lavalink.jar"

COPY --from=wireproxy /go/bin/wireproxy /usr/local/bin/wireproxy
COPY application.yml nginx.conf.template entrypoint.sh ./
RUN chmod +x entrypoint.sh && chown -R lavalink:lavalink /opt/Lavalink
USER lavalink

# JVM memory cap. Render Free has 512 MB for the WHOLE container: JVM heap + metaspace
# + code cache + direct buffers + thread stacks + nginx. -Xmx512M would let the heap
# alone fill the container and get the process OOM-killed, so the heap is capped at
# 256M and every other pool has its own ceiling (worst case ~430 MB + stacks + nginx).
# Measured locally: ~230 MB RSS idle (heap used ~50 MB, metaspace ~56 MB, code cache ~15 MB).
# -XX:+ExitOnOutOfMemoryError turns a Java OOM into a clean exit, so Render restarts
# the container instead of leaving a half-dead JVM behind nginx.
# Override JAVA_OPTS in Render's Environment tab to tune without editing this file.
ENV JAVA_OPTS="-Xms64M -Xmx256M -XX:MaxMetaspaceSize=96M -XX:MaxDirectMemorySize=48M -XX:ReservedCodeCacheSize=32M -Xss512k -XX:+UseSerialGC -XX:+ExitOnOutOfMemoryError -Djava.security.egd=file:/dev/./urandom"

# Render sets PORT (10000 by default); this line is only documentation.
EXPOSE 10000
ENTRYPOINT ["/opt/Lavalink/entrypoint.sh"]

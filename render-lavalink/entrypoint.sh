#!/usr/bin/env bash
# Starts nginx (public port + health endpoints) and Lavalink (private port) in one
# container. If either process exits, the container exits so Render restarts it.
set -euo pipefail

: "${LAVALINK_PASSWORD:?LAVALINK_PASSWORD is not set. Add it in Render > Environment.}"

# The password is written into a double-quoted nginx string for the /healthz probe,
# so reject the three characters that would break that string.
case "$LAVALINK_PASSWORD" in
  *'"'* | *'\'* | *'$'*)
    echo 'LAVALINK_PASSWORD must not contain " \ or $ (try: openssl rand -hex 24)' >&2
    exit 1
    ;;
esac

# Render injects PORT (10000 by default). Locally it falls back to 2333.
export PUBLIC_PORT="${PORT:-2333}"
export LAVALINK_INTERNAL_PORT="${LAVALINK_INTERNAL_PORT:-2334}"
if [ "$LAVALINK_INTERNAL_PORT" = "$PUBLIC_PORT" ]; then
  LAVALINK_INTERNAL_PORT=$((PUBLIC_PORT + 1))
fi

envsubst '${PUBLIC_PORT} ${LAVALINK_INTERNAL_PORT} ${LAVALINK_PASSWORD}' \
  < /opt/Lavalink/nginx.conf.template > /tmp/nginx.conf
nginx -e stderr -t -c /tmp/nginx.conf

echo "[entrypoint] nginx :${PUBLIC_PORT} -> Lavalink 127.0.0.1:${LAVALINK_INTERNAL_PORT}"
echo "[entrypoint] JAVA_OPTS=${JAVA_OPTS}"

nginx -e stderr -c /tmp/nginx.conf &
NGINX_PID=$!

# application.yml reads server.port from ${PORT:2333}; give Lavalink the private port.
# JAVA_OPTS is intentionally unquoted so it splits into separate JVM flags.
# shellcheck disable=SC2086
PORT="$LAVALINK_INTERNAL_PORT" java ${JAVA_OPTS} -jar /opt/Lavalink/Lavalink.jar &
LAVALINK_PID=$!

shutdown() {
  kill -TERM "$NGINX_PID" "$LAVALINK_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap 'shutdown; exit 0' TERM INT

# Block until the first of the two processes exits.
status=0
wait -n || status=$?
echo "[entrypoint] a child process exited (status ${status}); stopping the container" >&2
shutdown
exit "${status}"

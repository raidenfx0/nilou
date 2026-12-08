#!/usr/bin/env bash
# Starts nginx (public port + health endpoints) and Lavalink (private port) in one
# container, plus an optional Cloudflare WARP proxy for YouTube. If any of them exits,
# the container exits so Render restarts it.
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

# nginx first, so Render's health check on "/" passes while the steps below run.
nginx -e stderr -c /tmp/nginx.conf &
NGINX_PID=$!

# ── Optional: send Lavalink's outgoing HTTP through Cloudflare WARP ─────────────────
# YouTube answers Render's datacenter IP with HTTP 403. With a WARP profile it sees a
# Cloudflare IP instead. Turn it on by giving the container the profile that
# `wgcf generate` writes (wgcf-profile.conf), either as
#   - a Render Secret File named  warp.conf   (mounted at /etc/secrets/warp.conf), or
#   - an environment variable     WARP_CONF_B64  (the same file, base64-encoded).
# wireproxy turns the WireGuard profile into a local SOCKS5 proxy, and the JVM is told
# to use it for every outgoing TCP connection (-DsocksProxyHost). Lavalink's own
# "httpConfig" proxy setting is NOT used: it skips HTTPS sources such as YouTube.
# Lavalink is pointed at the proxy ONLY after a test request proves the tunnel works;
# if anything fails, Lavalink starts without it and a "[warp]" line says why.
WARP_PORT="${WARP_PROXY_PORT:-8118}"
WARP_CHECK_URL="${WARP_CHECK_URL:-https://www.cloudflare.com/cdn-cgi/trace}"
WARP_PID=""

start_warp() {
  local src=""
  if [ -s /etc/secrets/warp.conf ] && [ -r /etc/secrets/warp.conf ]; then
    src=/etc/secrets/warp.conf
  elif [ -n "${WARP_CONF_B64:-}" ]; then
    if ! (umask 077; printf '%s' "$WARP_CONF_B64" | base64 -d > /tmp/warp-src.conf) 2>/dev/null \
       || [ ! -s /tmp/warp-src.conf ]; then
      echo "[warp] WARP_CONF_B64 is not valid base64; starting without WARP" >&2
      return 0
    fi
    src=/tmp/warp-src.conf
  else
    if [ -s /etc/secrets/warp.conf ]; then
      echo "[warp] /etc/secrets/warp.conf exists but this user cannot read it; use WARP_CONF_B64 instead. Starting without WARP" >&2
    else
      echo "[warp] not configured (no /etc/secrets/warp.conf and no WARP_CONF_B64): Lavalink connects to YouTube directly"
    fi
    return 0
  fi

  # The profile plus a [Socks5] section for wireproxy's local proxy. tr strips Windows
  # line endings in case the file was pasted from a Windows machine.
  (umask 077; { tr -d '\r' < "$src"; printf '\n[Socks5]\nBindAddress = 127.0.0.1:%s\n' "$WARP_PORT"; } > /tmp/wireproxy.conf)
  if ! wireproxy -n -c /tmp/wireproxy.conf > /tmp/wireproxy-test.log 2>&1; then
    echo "[warp] the WARP profile is not a valid WireGuard config; starting without WARP. wireproxy said:" >&2
    head -n 3 /tmp/wireproxy-test.log | sed 's/^/[warp]   /' >&2
    return 0
  fi

  local quiet="-s"
  [ -n "${WARP_DEBUG:-}" ] && quiet=""
  # shellcheck disable=SC2086
  wireproxy $quiet -c /tmp/wireproxy.conf &
  local pid=$! attempt trace=""
  for attempt in 1 2 3; do
    sleep 1
    kill -0 "$pid" 2>/dev/null || break
    if trace=$(curl -sS --max-time 8 --socks5-hostname "127.0.0.1:${WARP_PORT}" "$WARP_CHECK_URL" 2>/dev/null) \
       && printf '%s\n' "$trace" | grep -Eq '^warp=(on|plus)$'; then
      WARP_PID=$pid
      export JAVA_OPTS="${JAVA_OPTS} -DsocksProxyHost=127.0.0.1 -DsocksProxyPort=${WARP_PORT}"
      echo "[warp] tunnel up (exit ip $(printf '%s\n' "$trace" | sed -n 's/^ip=//p'), colo $(printf '%s\n' "$trace" | sed -n 's/^colo=//p')): Lavalink's outgoing traffic now goes through Cloudflare WARP"
      return 0
    fi
  done
  echo "[warp] tunnel test failed (Render may block WireGuard's UDP, or the profile is rejected); starting without WARP. Set WARP_DEBUG=1 to see wireproxy's log." >&2
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  return 0
}
start_warp || true

# application.yml reads server.port from ${PORT:2333}; give Lavalink the private port.
# JAVA_OPTS is intentionally unquoted so it splits into separate JVM flags.
# shellcheck disable=SC2086
PORT="$LAVALINK_INTERNAL_PORT" java ${JAVA_OPTS} -jar /opt/Lavalink/Lavalink.jar &
LAVALINK_PID=$!

shutdown() {
  kill -TERM "$NGINX_PID" "$LAVALINK_PID" ${WARP_PID:+"$WARP_PID"} 2>/dev/null || true
  wait 2>/dev/null || true
}
trap 'shutdown; exit 0' TERM INT

# Block until the first of the processes exits.
status=0
wait -n || status=$?
echo "[entrypoint] a child process exited (status ${status}); stopping the container" >&2
shutdown
exit "${status}"

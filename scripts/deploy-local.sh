#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${PORT:-3000}"
BASE_URL="http://127.0.0.1:${PORT}"
LOG_FILE="${TETRACTOE_RELAY_LOG:-/tmp/tetractoe-relay.log}"

# Live-update streams are long-lived sockets. Raise the soft limit for this
# process when the host allows it; otherwise MAX_SSE_CONNECTIONS remains the
# effective cap.
ulimit -n 65535 2>/dev/null || echo "warning: could not raise the open-file limit; live-update capacity may be lower." >&2

npm run build

relay_healthy() {
  curl -fsS "${BASE_URL}/api/health" >/dev/null 2>&1
}

stop_relay() {
  local pids
  pids="$(lsof -ti "tcp:${PORT}" 2>/dev/null || true)"
  if [ -z "${pids}" ]; then
    return 0
  fi

  # Make sure we only stop something that looks like the relay, not an
  # unrelated process that happens to be using the port.
  local pid cmd
  for pid in ${pids}; do
    cmd="$(ps -p "${pid}" -o cmd= 2>/dev/null || true)"
    case "${cmd}" in
      *tsx*|*npm*|*node*) ;;
      *)
        echo "Port ${PORT} is held by PID ${pid} (${cmd}); refusing to stop it." >&2
        exit 1
        ;;
    esac
  done

  echo "Stopping existing relay on port ${PORT} (PID(s): ${pids})..."
  kill ${pids} 2>/dev/null || true
  for _ in $(seq 1 20); do
    if [ -z "$(lsof -ti "tcp:${PORT}" 2>/dev/null || true)" ]; then
      return 0
    fi
    sleep 0.25
  done

  echo "Port ${PORT} is still occupied after stopping the relay." >&2
  exit 1
}

start_relay() {
  echo "Starting relay on http://127.0.0.1:${PORT}..."
  NODE_ENV=production nohup npm start >"${LOG_FILE}" 2>&1 &

  for _ in $(seq 1 60); do
    if relay_healthy; then
      echo "Relay is ready."
      return 0
    fi
    sleep 0.5
  done

  echo "Relay did not become healthy. Recent log output from ${LOG_FILE}:" >&2
  tail -n 50 "${LOG_FILE}" >&2 || true
  exit 1
}

stop_relay
start_relay

if ! curl -fsS -o /dev/null "${BASE_URL}/"; then
  echo "Relay is running, but the built app is not being served at ${BASE_URL}/." >&2
  exit 1
fi

echo
echo "Local test URL: ${BASE_URL}"
if [ -n "${TETRACTOE_PUBLIC_URL:-}" ]; then
  echo "Tetractoe is available at ${TETRACTOE_PUBLIC_URL}"
else
  echo "Point your HTTPS reverse proxy at http://127.0.0.1:${PORT} to publish the app."
fi
echo "Open the public HTTPS URL on Android Chrome, then use \"Install app\" or \"Add to Home screen\"."

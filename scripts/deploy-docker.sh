#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${TETRACTOE_PORT:-3000}"
BASE_URL="http://127.0.0.1:${PORT}"

if ! command -v docker >/dev/null 2>&1; then
  echo "docker is not installed or not on PATH." >&2
  exit 1
fi

if [ ! -f .env ]; then
  echo "No .env found. Using the image defaults; copy docker.env.example to .env to customize relay settings."
fi

docker compose build
docker compose up -d

relay_healthy() {
  curl -fsS "${BASE_URL}/api/health" >/dev/null 2>&1
}

ready=false
for _ in $(seq 1 60); do
  if relay_healthy; then
    ready=true
    break
  fi
  sleep 1
done

if [ "${ready}" != true ]; then
  echo "Relay did not become healthy at ${BASE_URL}." >&2
  docker compose logs --tail=50 relay >&2 || true
  exit 1
fi

if ! curl -fsS -o /dev/null "${BASE_URL}/"; then
  echo "Relay is running, but the built app is not being served at ${BASE_URL}/." >&2
  exit 1
fi

echo "Relay is healthy at ${BASE_URL}."
echo

if command -v tailscale >/dev/null 2>&1; then
  tailscale serve status || true
  echo
  echo "If an existing Tailscale Serve/Funnel rule already proxies to 127.0.0.1:${PORT},"
  echo "the Docker relay is published there without changing the exposure mode."
  echo "The tailnet URL is the one shown by the Tailscale status output above."
else
  echo "tailscale is not installed; expose ${BASE_URL} through your HTTPS reverse proxy."
fi

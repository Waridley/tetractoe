#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

npm run build

if ! curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
  echo "Relay is not running. Start it first in another terminal:" >&2
  echo "  NODE_ENV=production npm start" >&2
  exit 1
fi

if ! command -v tailscale >/dev/null 2>&1; then
  echo "tailscale is not installed or not on PATH." >&2
  exit 1
fi

HOST="${TAILSCALE_HOST:-$(tailscale status --json | node -e 'const data = JSON.parse(require("node:fs").readFileSync(0, "utf8")); process.stdout.write(data.Self.DNSName.replace(/\.$/, ""));')}"

sudo tailscale serve --bg 3000
tailscale serve status

echo
echo "Tetralattice is available at https://${HOST}"
echo "Open that URL on the Android phone with Tailscale active, then install the PWA."

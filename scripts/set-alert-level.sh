#!/usr/bin/env bash
# Set the relay's adaptive alert level from the Docker host, over SSH.
# Usage: ./scripts/set-alert-level.sh <0-5|auto>
set -euo pipefail
cd "$(dirname "$0")/.."

level="${1:-}"
case "$level" in
  0 | 1 | 2 | 3 | 4 | 5 | auto) ;;
  *)
    echo "usage: $0 <0-5|auto>" >&2
    exit 1
    ;;
esac

docker compose exec -T relay sh -c 'printf %s "$1" > /data/alert-level' sh "$level"
echo "Relay alert level set to ${level}."

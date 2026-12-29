#!/usr/bin/env bash
set -euo pipefail

probe() {
  curl --fail --silent --show-error --connect-timeout 2 --max-time 4 --output /dev/null "$2"
  printf '%s ready\n' "$1"
}

probe API "http://127.0.0.1:${API_PORT:-3002}/health"
probe Collaboration "http://127.0.0.1:${COLLAB_PORT:-3001}/health"

# Optional diagnostics are operator-invoked and never part of core readiness.
if [[ "${1:-}" == "--optional" ]]; then
  probe Qdrant "http://127.0.0.1:6333/healthz"
  probe LiteLLM "http://127.0.0.1:4000/health"
fi

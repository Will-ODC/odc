#!/usr/bin/env bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT_DIR"

if [[ -f "${HOME}/.poll-agent.env" && -r "${HOME}/.poll-agent.env" ]]; then
  _had_xtrace=0
  case "$-" in *x*) _had_xtrace=1; set +x ;; esac
  set -a
  # shellcheck disable=SC1091
  source "${HOME}/.poll-agent.env"
  set +a
  (( _had_xtrace )) && set -x
  unset _had_xtrace
fi

API_PORT="${POLL_AGENT_PORT:-8081}"
WEB_PORT="${POLL_AGENT_WEB_PORT:-5174}"

echo "Building @odc/poll-agent..."
pnpm --filter @odc/poll-agent build

cleanup() {
  if [[ -n "${API_PID:-}" ]]; then kill "$API_PID" 2>/dev/null || true; fi
  if [[ -n "${WEB_PID:-}" ]]; then kill "$WEB_PID" 2>/dev/null || true; fi
}
trap cleanup EXIT INT TERM

POLL_AGENT_PORT="$API_PORT" node apps/poll-agent/dist/src/dev-server.js &
API_PID=$!

pnpm --filter @odc/poll-agent-web dev --host 127.0.0.1 --port "$WEB_PORT" &
WEB_PID=$!

echo ""
echo "Poll Agent stack running:"
echo "  UI:  http://127.0.0.1:${WEB_PORT}/"
echo "  API: http://127.0.0.1:${API_PORT}/api/health"
echo "Press Ctrl+C to stop both servers."
echo ""

wait "$API_PID" "$WEB_PID"

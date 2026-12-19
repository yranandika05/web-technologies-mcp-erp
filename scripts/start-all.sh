#!/usr/bin/env bash
# Starts ERPNext and the MCP chat host in Docker (Compose profile "chat") and enables the chat button.
# Needs ERPNEXT_API_KEY/SECRET and NIM settings in .env. Run setup-erpnext.sh once before.
# Stop everything with scripts/stop-erpnext.sh. Usage: scripts/start-all.sh
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/erpnext-common.sh"
[[ $# -eq 0 ]] || { echo "Usage: $0" >&2; exit 2; }
check_docker
check_config

# Build first: a compile error should show up before the long ERPNext start.
echo "Building the chat image ..."
compose --profile chat build chat

"$SCRIPT_DIR/start-erpnext.sh"

echo "Starting the chat host ..."
if ! compose --profile chat up -d --wait --wait-timeout 120 chat; then
  compose --profile chat logs --tail=30 chat >&2
  echo "The chat host did not start. Check the log above and the NIM/ERPNext settings in .env." >&2
  exit 1
fi
"$SCRIPT_DIR/setup-chat-widget.sh"

port="$(compose config --environment | sed -n 's/^CHAT_HOST_PORT=//p')"
echo "Chat:   http://localhost:${port:-3000}"
echo "Logs:   docker compose logs -f --tail=100 chat"

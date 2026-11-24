#!/usr/bin/env bash
# Starts ERPNext, enables the chat button and runs the MCP chat host in the foreground.
# Ctrl+C stops only the chat host; stop ERPNext with scripts/stop-erpnext.sh.
# Run setup-erpnext.sh once before. Usage: scripts/start-all.sh
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
[[ $# -eq 0 ]] || { echo "Usage: $0" >&2; exit 2; }
for tool in node npm; do
  command -v "$tool" >/dev/null 2>&1 || { echo "$tool is missing. Install Node.js and retry." >&2; exit 1; }
done

# Build first: a compile error should show up before the long ERPNext start.
for package in packages/mcp-server apps/host; do
  echo "Building $package ..."
  cd "$PROJECT_ROOT/$package"
  [[ -d node_modules ]] || npm ci
  npm run --silent build
done

"$SCRIPT_DIR/start-erpnext.sh"
"$SCRIPT_DIR/setup-chat-widget.sh"

echo "Starting the chat host (Ctrl+C to stop) ..."
cd "$PROJECT_ROOT/apps/host"
exec node dist/index.js

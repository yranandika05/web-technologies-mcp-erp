#!/usr/bin/env bash
# Seeds the ERPNext demo data from docs/ (see docs/demo-data.md). Run after the ERPNext setup wizard.
# Safe to run repeatedly (existing data is kept). Usage: scripts/seed-demo-data.sh
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/erpnext-common.sh"
[[ $# -eq 0 ]] || { echo "Usage: $0" >&2; exit 2; }
check_docker
check_config

site="$(grep -E '^SITE_NAME=' "$PROJECT_ROOT/.env" | cut -d= -f2- || true)"
csv_files=(
  "erpnext_dummy_items.csv"
  "Stock Entry - Demo Material Receipts.csv"
  "demo-item-prices.csv"
  "demo-stock-movements.csv"
)

# Copy the CSVs into the container via stdin (works the same on Linux, macOS and Git Bash).
compose exec -T backend bash -c 'rm -rf /tmp/mcp-demo && mkdir /tmp/mcp-demo'
for file in "${csv_files[@]}"; do
  compose exec -T -e FILE="$file" backend bash -c 'cat > "/tmp/mcp-demo/$FILE"' < "$PROJECT_ROOT/docs/$file"
done

# bash -c with cd: Git Bash on Windows would rewrite a bare /home/... argument.
# Frappe expects to run from the sites directory.
compose exec -T -e SITE="$site" backend bash -c '
  cd ~/frappe-bench/sites
  ~/frappe-bench/env/bin/python - "$SITE" /tmp/mcp-demo
  status=$?
  rm -rf /tmp/mcp-demo
  exit $status
' < "$PROJECT_ROOT/docker/erpnext/seed-demo-data.py"

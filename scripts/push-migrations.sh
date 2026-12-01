#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# push-migrations.sh — apply supabase/migrations/*.sql to a Supabase project.
#
# The app performs this automatically on first request (see sql-runner.ts), so
# this script is only needed for a manual push from CI or a local shell.
#
#   SUPABASE_URL=https://xxxx.supabase.co \
#   SUPABASE_SERVICE_ROLE_KEY=eyJ... \
#   bash scripts/push-migrations.sh
# ---------------------------------------------------------------------------
set -euo pipefail

BASE="${SUPABASE_URL:?set SUPABASE_URL}"
KEY="${SUPABASE_SERVICE_ROLE_KEY:?set SUPABASE_SERVICE_ROLE_KEY}"
RPC="$BASE/rest/v1/rpc/exec_script"

send() {
  python3 - "$RPC" "$KEY" "$1" <<'PY'
import json, sys, urllib.request, urllib.error
url, key, sql = sys.argv[1], sys.argv[2], sys.argv[3]
req = urllib.request.Request(
    url,
    data=json.dumps({"q": sql}).encode(),
    headers={"content-type": "application/json", "apikey": key, "authorization": "Bearer " + key},
    method="POST",
)
try:
    print("   " + urllib.request.urlopen(req, timeout=300).read().decode()[:80])
except urllib.error.HTTPError as e:
    print("   FAILED:", e.code, e.read().decode()[:600])
    sys.exit(1)
PY
}

for f in supabase/migrations/*.sql; do
  name="$(basename "$f")"
  echo "→ $name"
  send "$(cat "$f")"
  send "insert into public._afa_migrations(id) values ('$name') on conflict do nothing"
done

echo "✓ all migrations applied"

#!/bin/sh
# Re-run the 2026-12-15 password audit probe (#902).
#
#   pnpm install --frozen-lockfile && pnpm --filter @odc/pulse build
#   PULSE_DATABASE_URL=postgres://... docs/security/attacks/password-2026-12-15/run.sh
#
# Needs a disposable PostgreSQL: the probe creates its own schema (audit_xxxx)
# through the production migration runner and leaves it behind for inspection.
# Exit status is non-zero if any check failed or if the served log (stdout of
# the probe) contains the canary passwords, a scrypt string, or a probe address.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
log=$(mktemp)
status=0
node "$here/probe.mjs" "$root/apps/pulse/dist" >"$log" || status=$?
lines=$(wc -l <"$log" | tr -d ' ')
echo "INFO served log: $lines lines" >&2
if grep -E 'Canary-Pw-7731-zeta|Second-Canary-4402-kappa|\$scrypt\$|@probe\.test' "$log" >&2; then
  echo "FAIL the served log holds a password, a hash or an address (lines above)" >&2
  status=1
else
  echo "PASS the served log holds no password, hash or probe address" >&2
fi
rm -f "$log"
exit $status

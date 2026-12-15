# Password audit probe (2026-12-15, #902)

Retained for `../../password-audit-2026-12-15.md`. `run.sh` builds nothing:
build `apps/pulse` first, then point `PULSE_DATABASE_URL` at a disposable
PostgreSQL and set `PULSE_AUDIT_DISPOSABLE_DB=1`. Both `run.sh` and
`probe.mjs` refuse to run without that variable, so the probe cannot leave a
test schema in a real database. Client addresses come only from the
documentation ranges 198.51.100.0/24 and 203.0.113.0/24. `probe.mjs` drives the production wiring (`buildServer`) at the
real scrypt cost and prints PASS/FAIL per check on stderr. `run.sh` scans the
served log (stdout) for the probe's canary passwords, `$scrypt$` strings and
addresses. Each run leaves an `audit_xxxx` schema behind. Every secret in the
probe is a throwaway value generated for it.

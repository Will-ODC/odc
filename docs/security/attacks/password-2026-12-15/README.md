# Password audit probe (2026-12-15, #902)

Retained for `../../password-audit-2026-12-15.md`. `run.sh` builds nothing:
build `apps/pulse` first, then point `PULSE_DATABASE_URL` at a disposable
PostgreSQL. `probe.mjs` drives the production wiring (`buildServer`) at the
real scrypt cost and prints PASS/FAIL per check on stderr. `run.sh` scans the
served log (stdout) for the probe's canary passwords, `$scrypt$` strings and
addresses. Each run leaves an `audit_xxxx` schema behind. Every secret in the
probe is a throwaway value generated for it.

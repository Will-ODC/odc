---
name: odc-contracts
description: Spec-writing and canonical-hashing discipline for contracts/, including the genesis rehearsal gate. Use this skill whenever drafting or editing anything in contracts/, defining event schemas, hashing rules, serialization, export formats, or fixtures, and when preparing or running the genesis rehearsal before freeze.
---

# ODC Contracts Discipline

The one domain where a confident agent will produce something subtly wrong,
and where wrong is permanent by the project's own definition. Slow down here.

## Changing `contracts/`

Additive only. The procedure:

1. Propose in `CONTRACTS-CHANGE.md`: what, why, which services affected.
2. Bump the version; old events remain valid forever; verifiers must
   accept all published versions.
3. Add/extend golden fixtures for the new version.
4. NEVER: rename/remove fields, alter hashing, reinterpret existing types.
   If it feels necessary, stop and escalate to an `odc-architect` planning session —
   this is an architecture decision, not an edit.

## Spec style

- Normative RFC-2119 language (MUST/MUST NOT/SHOULD). No "typically" or "usually".
- Every normative sentence is paired with a test vector in `contracts/fixtures/`.
- Acid test before calling a spec done: **could two conforming implementations
  produce different bytes? Then the spec is not done.**
- Specs must be implementable in TypeScript AND Go from the text alone.
  Anything that only works in one language is a spec bug.

## Serialization pitfalls checklist (all MUST be pinned explicitly)

- The hash preimage is spelled as a **byte-string construction**, never
  "hash the JSON".
- UTF-8 only. Key ordering rule stated. Unicode normalization stated.
- No floats in hashed payloads — integers or decimal strings only.
- Hex is lowercase. `ts` format pinned (RFC 3339 UTC, precision stated).
- NDJSON: LF only, no trailing whitespace, final-newline rule stated.
- Empty vs null vs absent field: distinguished explicitly, per field.
- Semantically-equal JSON with different bytes: decide whether it hashes
  differently or is REJECTED as non-canonical — and say which, with a vector.

## Golden fixtures

Every rule gets a vector in `contracts/fixtures/`: canonical events with
precomputed hashes, plus at least one adversarial vector per pitfall above.
Fixtures are checked by the `checks` job in `.github/workflows/repo.yml`
(service tests, `go test` in the Go verifier, the rehearsal and
`fixtures-manifest.sh`). **Cross-language gate:** identical fixture hashes must be
independently reproduced in TypeScript and Go before freeze.

## Genesis rehearsal (the gate to RELEASE CANDIDATE — a checklist, not a vibe)

1. Build a throwaway chain against the draft contracts (one context).
2. Export it. Verify it with both throwaway verifiers, Go and TypeScript, each
   built by `odc-verifier-builder` from the drafts ALONE, in its own fresh
   context.
3. Run the tamper matrix — each case must yield INVALID at the right line from
   both verifiers:
   byte flip · line deletion · line reordering · truncation · duplicated seq ·
   wrong prev_hash · re-serialized-but-equivalent line · wrong `--head`.
4. Every ambiguity either implementation hit becomes a spec edit; then the
   rehearsal RERUNS from step 1.
5. Passing the rehearsal (and the T9 audit) exits `contracts/` to **RELEASE
   CANDIDATE — NOT to a freeze.** ADR-0007 deferred the `contracts-v1` tag until
   real operational use, so Phase 1 builds against the RC while specs stay
   fixable. Three states: DRAFTING → RELEASE CANDIDATE → FROZEN. The freeze, when
   it comes, is a status flip in `contracts/README.md` + the `contracts-v1` tag +
   `contracts-guard` enforcing it; what the tag makes immutable is defined by
   **ADR-0008's four file-kind rules** (golden data add-only; `index.json`
   append-only; `MANIFEST.sha256` regenerable-not-deletable; `fixtures/README.md`
   exempt), not the blanket "nothing under `fixtures/`" rule that predated it.

Keep the rehearsal scripts (`pnpm --filter @odc/rehearsal rehearse`, run in
the `checks` job); they seed `just smoke`, still a Phase 2 TODO in the justfile.

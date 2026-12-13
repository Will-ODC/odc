---
name: odc-contracts
description: >-
  Drafts and reviews ODC protocol specs and fixtures. Use for changes under contracts/, event schemas, canonical hashing or serialization, export formats, golden vectors, or the genesis rehearsal.
---

# ODC Contracts Discipline

## Changing contracts

Follow the [repository rules](../../../CLAUDE.md#non-negotiable-rules-from-the-implementation-plan).

1. Propose the change in `contracts/CONTRACTS-CHANGE.md` with what changes, why and which services it affects.
2. Bump the touched spec's version. Keep old events valid and verifiers compatible with every published version.
3. Add or extend golden fixtures for the new version.
4. Never rename or remove fields, alter hashing or reinterpret existing types.
   If the change needs any of these, stop and escalate to an `odc-architect`
   planning session for an architecture decision.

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

## Genesis rehearsal

When preparing or running the gate, follow the [rehearsal and freeze checklist](genesis-rehearsal.md).

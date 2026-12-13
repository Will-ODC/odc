# Genesis rehearsal

1. Build a throwaway chain against the draft contracts (one context).
2. Export it. Verify it with both throwaway verifiers, Go and TypeScript, built
   independently by `odc-verifier-builder` from the drafts ALONE (fresh context
   for each verifier).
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
   `contracts-guard` enforcing it. Once the tag exists, the guard rejects every
   change to `contracts/hashing.md`, including prose-only edits. For fixtures,
   the guard enforces **ADR-0008's four file-kind rules** (golden data add-only;
   `index.json` append-only; `MANIFEST.sha256` regenerable-not-deletable;
   `fixtures/README.md` exempt).

Keep the rehearsal scripts (`pnpm --filter @odc/rehearsal rehearse`, run in
the `checks` job of `.github/workflows/repo.yml`); they seed `just smoke`, still a Phase 2 TODO in the justfile.

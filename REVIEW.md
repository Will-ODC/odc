# Review instructions

What to flag in an ODC pull request, and what not to. This file is the one
home for those rules. It is read by our fresh-context reviewers
(`.claude/skills/odc-code-review/SKILL.md`, which owns the procedure, the
verdict format and the merge gate), by Claude Code's built-in `/code-review`,
and by Claude Code Review if it is ever turned on for this repository. Keep it
self-contained: no `@` includes, because `master`'s ruleset does not count as
protected for Claude Code Review, so includes would be read as plain text.
Project context belongs in `CLAUDE.md`, not here.

## Severity

Four tags. The left column is what our reviewers write; the right is the
Claude Code Review name for the same thing.

| ODC tag          | Claude Code Review | Meaning                                                  |
| ---------------- | ------------------ | -------------------------------------------------------- |
| `[BLOCKING]`     | Important          | Must be fixed on this branch before merge                |
| `[SHOULD]`       | Nit (top of list)  | Worth fixing now; does not block alone                   |
| `[NIT]`          | Nit                | Style or preference; the author may ignore it            |
| `[PRE-EXISTING]` | Pre-existing       | A real bug this PR did not introduce; never blocks merge |

Important (`[BLOCKING]`) here means only:

- a correctness bug that would break behavior, lose or corrupt data, or block a
  rollback;
- a security hole: an unauthenticated mutating endpoint, string-built SQL, a
  key or secret in a log, fixture or error message;
- a charter red flag in a charter-governed path (below);
- a boundary violation (below);
- a missing test that `odc-testing` requires for the changed behavior;
- a PR description that does not say what changed, why, and how it was tested.

Report at most five nits per review. A wall of nits is a failed review.

## Which rules apply: check the path first

- **Charter-governed:** `contracts/`, `services/`, `tools/`. Every rule in this
  file applies.
- **Charter-exempt** by operator decision: `apps/pulse`, `apps/pulse-web`,
  `apps/poll-agent`, `apps/poll-agent-web`. The charter red flags do NOT apply.
  Their votes and records are deliberately plain and mutable, with no keys,
  signatures or hash chain. Never report a mutable record, an UPDATE, or a
  missing signature there. Boundaries, security and quality still apply.
- **Docs and memory** (`docs/`, `memory/`, `*.md`): report only statements that
  are wrong against the repo as it stands (a file, command, section or PR that
  does not exist or says otherwise), and rule changes that contradict
  `docs/charter.md` or another skill. No prose-style nits.

## Charter red flags (charter-governed paths only; always Important)

- Any UPDATE or DELETE on an event table, or a code path that could produce one
  (ORM save on an event model, a migration that alters event rows, a superuser
  path).
- Linkage-map data (identity's private map) in any response, log line, metric,
  error message or export.
- Ballot and sentiment data touching the same store, queue, pipe or endpoint.
- Any way for a voter to prove a ballot's contents to a third party.
- Free-text user content written into the log (MVP: titles only).
- `services/identity` signing ballots, or `services/signer` holding the linkage
  map (ADR-0043).
- Event-schema drift: a change to fields, types or hashing without a legal
  additive `contracts/` change and version bump.

## Boundaries (always Important)

- A service reading another service's tables or private modules. Services talk
  only through public APIs.
- Any import or read from `apps/**` into `services/**`, `contracts/**`,
  `tools/**` or a sibling app. The one exception is `tests/pulse-integration/`,
  which may import Pulse app sources for cross-package tests; production code
  never may.
- Verifier independence: `services/verifier/` or `tools/verifier-ts/` code that
  draws on ledger source or on the other verifier, rather than on `contracts/`
  alone.
- A new or changed endpoint that is not reflected in that package's `API.md`.

## Always check

- Mutating endpoints authenticate, and signatures are verified before append.
- Queries are parameterized.
- Errors are handled at boundaries: nothing swallowed, failure messages say what
  to do.
- Tests assert behavior, not implementation details, and cover the error path
  the change adds.
- New migrations follow `odc-storage`: event tables are INSERT-only by grant,
  not only by convention.
- User-visible strings in `services/web` follow the dictionary in `odc-ui`'s `services-web.md`.
- The diff matches the ticket it names: work the ticket gives to another
  ticket is `[SHOULD]`.

## Do not report

CI already enforces these on every PR, so a finding about them is noise:

- formatting (Prettier), lint (ESLint), type errors;
- import boundaries that `pnpm test:boundaries` catches;
- diff size (`diff-size`), including its exemptions for Markdown, fixtures,
  mockups, the verifiers and the charter-exempt apps;
- `contracts/` version lines, the `CONTRACTS-CHANGE.md` entry and the freeze
  (`contracts-guard`);
- a missing `memory/INDEX.md` row (`memory-index`);
- the fixtures manifest.

Also skip lockfiles, generated golden vectors under `contracts/fixtures/` (check
the generator instead), and test-only code that breaks a production rule on
purpose.

## Evidence

- Every finding cites `file:line` in the code as it is at the PR head.
- A claim about behavior cites the line that does it, not an inference from a
  name or a comment.
- Before reporting an Important finding, try to disprove it by reading the code
  around it. If you cannot confirm it, drop it or say plainly that it is
  unconfirmed.
- A bug in lines this PR did not change is `[PRE-EXISTING]`, reported after the
  others, and never a reason to block.

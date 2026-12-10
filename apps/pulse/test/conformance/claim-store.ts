import assert from "node:assert/strict";
import { describe, test, type TestContext } from "node:test";
import type {
  ClaimStore,
  NewVoter,
  PendingClaim,
  VoterStore,
} from "../../src/identity/store.js";
import type { MakeStore, SuiteOptions } from "./make.js";

/** Milliseconds on purpose: a store that drops them fails the round trips. */
const AT = new Date("2026-08-09T12:00:00.123Z");
const LATER = new Date(AT.getTime() + 15 * 60_000);
const PASSWORD = { hash: "password-hash", setAt: AT };

function account(pending: PendingClaim): NewVoter {
  return {
    id: "voter-1",
    community: pending.community,
    assurance: "email",
    claimedAt: AT,
    proofEmailsOptIn: pending.proofEmailsOptIn,
  };
}

function claim(overrides: Partial<PendingClaim> = {}): PendingClaim {
  return {
    tokenHash: "hash-1",
    kind: "email",
    subject: "ada@student.ubc.ca",
    community: "ubc-students",
    proofEmailsOptIn: false,
    createdAt: AT,
    expiresAt: LATER,
    ...overrides,
  };
}

// Fixtures in this suite use up to three live links for one subject.
async function insertClaim(
  store: ClaimStore,
  pending: PendingClaim,
): Promise<void> {
  assert.equal(await store.putIfBelowCap(pending, 3), true);
}

/**
 * What every `ClaimStore` must do, whatever keeps its rows.
 *
 * `ClaimService` is tested through the in-memory store in `claim.test.ts`.
 * These pin the store's own contract — the one that service relies on — which
 * had no tests of its own before a second implementation needed them.
 */
export function claimStoreConformance(
  label: string,
  make: MakeStore<{ claims: ClaimStore; voters: VoterStore }>,
  options: SuiteOptions = {},
): void {
  const fresh = async (t: TestContext) => (await make(() => AT, t)).claims;

  describe(
    `ClaimStore conformance: ${label}`,
    { skip: options.skip ?? false },
    () => {
      test("returns_a_claim_by_its_token_hash", async (t) => {
        // An unused claim comes back with no `usedAt` key at all.
        const store = await fresh(t);
        const stored = claim({ proofEmailsOptIn: true });
        await insertClaim(store, stored);
        assert.deepEqual(await store.byTokenHash("hash-1"), stored);
        assert.equal(await store.byTokenHash("hash-2"), undefined);
      });

      for (const path of ["new", "existing"] as const) {
        test(`discards_the_signup_password_for_the_${path}_owner_with_a_case_variant_address`, async (t) => {
          const { claims, voters } = await make(() => AT, t);
          const ownerEmail = "ADA@EXAMPLE.TEST";
          const pending = claim({
            subject: "ada@example.test",
            community: null,
            pendingPassword: { hash: PASSWORD.hash, binding: "cookie-hash" },
          });
          const voter = account(pending);
          if (path === "existing") {
            await voters.create(voter, {
              kind: "email",
              value: pending.subject,
              verifiedAt: AT,
            });
          }
          await insertClaim(claims, pending);

          const confirmed = await claims.confirmSignup(
            pending,
            voter,
            PASSWORD,
            ownerEmail,
          );

          assert.equal(confirmed?.password, "owner");
          assert.equal(confirmed.firstTime, path === "new");
          assert.equal(await voters.getPassword(voter.id), undefined);
          assert.equal(await claims.wasUsed(pending.tokenHash), true);
        });
      }

      for (const held of [false, true]) {
        test(`confirming_a_signup_for_an_existing_account_${held ? "with" : "without"}_a_password_says_${held ? "changed" : "set"}`, async (t) => {
          const { claims, voters } = await make(() => AT, t);
          const pending = claim({
            community: null,
            pendingPassword: { hash: PASSWORD.hash, binding: "cookie-hash" },
          });
          const voter = account(pending);
          await voters.create(
            voter,
            { kind: "email", value: pending.subject, verifiedAt: AT },
            held ? { hash: "older", setAt: AT } : undefined,
          );
          await insertClaim(claims, pending);
          const confirmed = await claims.confirmSignup(
            pending,
            voter,
            PASSWORD,
          );
          assert.equal(confirmed?.password, "saved");
          assert.equal(confirmed.passwordChange, held ? "changed" : "set");
          assert.deepEqual(confirmed.noticeAddresses, [pending.subject]);
          assert.equal(confirmed.voter.sessionGeneration, 1);
          assert.deepEqual(await voters.getPassword(voter.id), PASSWORD);
        });
      }

      test("confirm_signup_leaves_an_ordinary_link_unspent", async (t) => {
        const store = await fresh(t);
        const pending = claim({ community: null });
        await insertClaim(store, pending);

        assert.equal(
          await store.confirmSignup(pending, account(pending), PASSWORD),
          undefined,
        );
        assert.deepEqual(await store.byTokenHash(pending.tokenHash), pending);
        assert.equal(await store.wasUsed(pending.tokenHash), false);
      });

      test("a_signup_reservation_counts_but_is_invisible_until_its_hash_is_committed", async (t) => {
        const store = await fresh(t);
        const pending = claim({ subject: "ADA@STUDENT.UBC.CA" });
        const reserved = (tokenHash: string, createdAt = AT) =>
          store.reserveSignup(
            {
              ...pending,
              tokenHash,
              createdAt,
              expiresAt: new Date(createdAt.getTime() + 15 * 60_000),
            },
            "cookie-hash",
            1,
          );
        assert.equal(await reserved("hash-1"), true);
        assert.equal(await reserved("hash-2"), false);
        assert.equal(await store.byTokenHash("hash-1"), undefined);
        assert.equal(
          await store.confirmSignup(pending, account(pending), PASSWORD),
          undefined,
        );
        assert.equal(await store.markUsed("hash-1", AT), false);
        assert.equal(await store.wasUsed("hash-1"), false);
        assert.deepEqual(
          await store.liveFor("email", pending.subject, AT, "signup"),
          [],
        );
        assert.equal(
          await store.putIfBelowCap(claim({ tokenHash: "ordinary" }), 1),
          true,
        );
        assert.equal(
          await store.commitSignupHash("hash-1", "password-hash", AT),
          true,
        );
        assert.equal(
          await store.commitSignupHash("hash-1", "replacement", AT),
          false,
        );
        assert.deepEqual((await store.byTokenHash("hash-1"))?.pendingPassword, {
          hash: "password-hash",
          binding: "cookie-hash",
        });
        assert.equal(await reserved("hash-2"), false);
        assert.equal(await store.markUsed("hash-1", AT), true);
        assert.equal(await reserved("hash-2"), true);
        await store.discard("hash-2");
        assert.equal(
          await store.commitSignupHash("hash-2", "password-hash", AT),
          false,
        );
        assert.equal(await reserved("hash-3"), true);
        assert.equal(
          await store.commitSignupHash("hash-3", "password-hash", LATER),
          false,
        );
        assert.equal(await reserved("hash-4", LATER), true);
        assert.equal(await store.byTokenHash("hash-3"), undefined);
      });

      test("round_trips_a_pending_password_and_caps_each_claim_kind_separately", async (t) => {
        const store = await fresh(t);
        const signup = claim({
          tokenHash: "signup",
          pendingPassword: { hash: "password-hash", binding: "cookie-hash" },
        });
        const link = claim();
        assert.deepEqual(
          await Promise.all([
            store.putIfBelowCap(link, 1),
            store.putIfBelowCap(signup, 1),
          ]),
          [true, true],
        );
        assert.deepEqual(await store.byTokenHash("signup"), signup);
        assert.equal(
          await store.putIfBelowCap({ ...signup, tokenHash: "signup-2" }, 1),
          false,
        );
        assert.equal(
          await store.putIfBelowCap({ ...link, tokenHash: "link-2" }, 1),
          false,
        );
        const variant = link.subject.toUpperCase();
        assert.deepEqual(await store.liveFor("email", variant, AT), [link]);
        assert.deepEqual(await store.liveFor("email", variant, AT, "signup"), [
          signup,
        ]);
        assert.equal(await store.markUsed("signup", AT), true);
        assert.equal(await store.byTokenHash("signup"), undefined);
        assert.equal(await store.wasUsed("signup"), true);
        assert.deepEqual(
          await store.liveFor("email", variant, AT, "signup"),
          [],
        );
      });

      test("a_discarded_claim_neither_reads_back_nor_counts", async (t) => {
        // P4a: a link whose email the provider refused never left pulse, so
        // it must stop counting against the address's live-link cap.
        const store = await fresh(t);
        await insertClaim(store, claim());
        await insertClaim(store, claim({ tokenHash: "hash-2" }));
        await store.discard("hash-1");
        assert.equal(await store.byTokenHash("hash-1"), undefined);
        const live = await store.liveFor("email", "ada@student.ubc.ca", AT);
        assert.deepEqual(
          live.map((c) => c.tokenHash),
          ["hash-2"],
        );
      });

      test("discarding_a_claim_that_is_not_there_changes_nothing", async (t) => {
        const store = await fresh(t);
        await insertClaim(store, claim());
        await store.discard("hash-404");
        assert.deepEqual(await store.byTokenHash("hash-1"), claim());
      });

      test("discard_keeps_the_hash_only_record_that_a_link_was_used", async (t) => {
        const store = await fresh(t);
        await insertClaim(store, claim());
        assert.equal(await store.markUsed("hash-1", AT), true);
        await store.discard("hash-1");
        assert.equal(await store.byTokenHash("hash-1"), undefined);
        assert.equal(await store.wasUsed("hash-1"), true);
      });

      test("a_claim_with_no_community_reads_back_as_null_everywhere", async (t) => {
        // ADR-0030: an address no community claims still gets a link, and
        // its claim carries community null to the redeem that copies it onto
        // the voter. Null, not undefined or "", through every read.
        const store = await fresh(t);
        const stored = claim({ subject: "jo@gmail.com", community: null });
        await insertClaim(store, stored);
        assert.deepEqual(await store.byTokenHash("hash-1"), stored);

        const live = await store.liveFor("email", "jo@gmail.com", AT);
        assert.deepEqual(live, [stored]);

        await store.markUsed("hash-1", AT);
        assert.equal(await store.byTokenHash("hash-1"), undefined);
        assert.equal(await store.wasUsed("hash-1"), true);
      });

      test("spending_a_link_deletes_its_pending_data_and_keeps_only_its_hash", async (t) => {
        const store = await fresh(t);
        await insertClaim(store, claim());
        assert.equal(await store.wasUsed("hash-1"), false);
        assert.equal(await store.markUsed("hash-1", AT), true);
        assert.equal(await store.byTokenHash("hash-1"), undefined);
        assert.equal(await store.wasUsed("hash-1"), true);
        assert.equal(await store.wasUsed("unknown"), false);
      });

      test("the_next_write_sweeps_expired_claims_for_all_subjects_at_the_boundary", async (t) => {
        const store = await fresh(t);
        await insertClaim(store, claim({ tokenHash: "expired" }));
        await insertClaim(
          store,
          claim({
            tokenHash: "still-live",
            expiresAt: new Date(LATER.getTime() + 1),
          }),
        );
        await insertClaim(
          store,
          claim({
            tokenHash: "new",
            subject: "other@example.test",
            createdAt: LATER,
            expiresAt: new Date(LATER.getTime() + 15 * 60_000),
          }),
        );
        assert.equal(await store.byTokenHash("expired"), undefined);
        assert.equal(await store.wasUsed("expired"), false);
        assert.ok(await store.byTokenHash("still-live"));
        assert.ok(await store.byTokenHash("new"));
      });

      test("purge_removes_expired_pending_and_old_used_rows_but_keeps_live_rows", async (t) => {
        const store = await fresh(t);
        await insertClaim(store, claim({ tokenHash: "expired" }));
        await insertClaim(
          store,
          claim({
            tokenHash: "live",
            expiresAt: new Date(LATER.getTime() + 1),
          }),
        );
        await insertClaim(store, claim({ tokenHash: "old-used" }));
        assert.equal(await store.markUsed("old-used", AT), true);
        await insertClaim(store, claim({ tokenHash: "recent-used" }));
        assert.equal(
          await store.markUsed("recent-used", new Date(AT.getTime() + 1)),
          true,
        );

        await store.purgeExpired(LATER, AT);

        assert.equal(await store.byTokenHash("expired"), undefined);
        assert.ok(await store.byTokenHash("live"));
        assert.equal(await store.wasUsed("old-used"), false);
        assert.equal(await store.wasUsed("recent-used"), true);
      });

      test("an_expired_claim_cannot_be_spent_even_before_the_next_sweep", async (t) => {
        const store = await fresh(t);
        await insertClaim(store, claim());
        assert.equal(await store.markUsed("hash-1", LATER), false);
        assert.equal(await store.wasUsed("hash-1"), false);
      });

      test("marking_an_unknown_claim_used_changes_nothing", async (t) => {
        const store = await fresh(t);
        assert.equal(await store.markUsed("hash-1", AT), false);
        assert.equal(await store.byTokenHash("hash-1"), undefined);
      });

      test("a_link_can_be_spent_only_once", async (t) => {
        // The second spend answers false; no pending personal data remains.
        // ClaimService relies on this answer, not on a read taken before it —
        // that read is what two simultaneous clicks both get wrong.
        const store = await fresh(t);
        await insertClaim(store, claim());
        const first = new Date(AT.getTime() + 60_000);
        assert.equal(await store.markUsed("hash-1", first), true);
        assert.equal(
          await store.markUsed("hash-1", new Date(first.getTime() + 60_000)),
          false,
        );
        assert.equal(await store.byTokenHash("hash-1"), undefined);
        assert.equal(await store.wasUsed("hash-1"), true);
      });

      test("live_links_are_the_unused_unexpired_ones_for_that_address", async (t) => {
        const store = await fresh(t);
        await insertClaim(store, claim({ tokenHash: "live" }));
        await insertClaim(store, claim({ tokenHash: "used" }));
        await store.markUsed("used", AT);
        // Expiring exactly now counts as expired: `ClaimService` refuses a link
        // whose `expiresAt <= now`, so calling it live would disagree with it.
        await insertClaim(
          store,
          claim({ tokenHash: "expired-now", expiresAt: AT }),
        );
        await insertClaim(
          store,
          claim({ tokenHash: "other-address", subject: "sam@student.ubc.ca" }),
        );

        const live = await store.liveFor("email", "ada@student.ubc.ca", AT);
        assert.deepEqual(
          live.map((c) => c.tokenHash),
          ["live"],
        );
      });

      test("a_claim_reads_back_its_kind_and_subject", async (t) => {
        // P8 (ADR-0033): a link proves a credential of some kind, and the
        // address it was sent to is that credential's subject.
        const store = await fresh(t);
        await insertClaim(store, claim());
        const stored = await store.byTokenHash("hash-1");
        assert.equal(stored?.kind, "email");
        assert.equal(stored?.subject, "ada@student.ubc.ca");
      });

      test("live_links_are_counted_per_kind_as_well_as_per_subject", async (t) => {
        // The throttle is on the pair. Only `email` exists today, so the other
        // half is read through the lookup: the same subject under a kind that
        // is not `email` has no live links.
        const store = await fresh(t);
        await insertClaim(store, claim({ tokenHash: "one" }));
        await insertClaim(store, claim({ tokenHash: "two" }));
        assert.deepEqual(
          (await store.liveFor("email", "ada@student.ubc.ca", AT))
            .map((c) => c.tokenHash)
            .sort(),
          ["one", "two"],
        );
        assert.deepEqual(
          await store.liveFor("in_person" as "email", "ada@student.ubc.ca", AT),
          [],
        );
      });
    },
  );
}

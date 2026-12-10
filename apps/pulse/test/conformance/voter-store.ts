import assert from "node:assert/strict";
import { describe, test, type TestContext } from "node:test";
import {
  CredentialNotHeldError,
  CredentialTakenError,
  LastCredentialError,
  type Credential,
  type NewVoter,
  type VoterStore,
} from "../../src/identity/store.js";
import type { MakeStore, SuiteOptions } from "./make.js";

/** Milliseconds on purpose: a store that drops them fails the round trips. */
const AT = new Date("2026-08-09T12:00:00.123Z");

function voter(overrides: Partial<NewVoter> = {}): NewVoter {
  return {
    id: "voter-1",
    community: "ubc-students",
    assurance: "email",
    claimedAt: AT,
    proofEmailsOptIn: false,
    ...overrides,
  };
}

/** The credential a mailed link proves: that they hold this address. */
function email(
  address = "ada@student.ubc.ca",
  params?: Record<string, unknown>,
): Credential {
  return {
    kind: "email",
    value: address,
    verifiedAt: AT,
    ...(params ? { params } : {}),
  };
}

/** Google's `sub` and Facebook's app-scoped id: subjects, never addresses. */
const SUB = "109876543210987654321";
const FB = "1234567890";

function google(subject = SUB): Credential {
  return { kind: "google", value: subject, verifiedAt: AT, params: {} };
}

function facebook(subject = FB): Credential {
  return { kind: "facebook", value: subject, verifiedAt: AT, params: {} };
}

/** What every `VoterStore` must do, whatever keeps its rows. */
export function voterStoreConformance(
  label: string,
  make: MakeStore<VoterStore>,
  options: SuiteOptions = {},
): void {
  const fresh = (t: TestContext) => make(() => AT, t);

  describe(
    `VoterStore conformance: ${label}`,
    { skip: options.skip ?? false },
    () => {
      test("finds_a_voter_by_address_and_by_id", async (t) => {
        // The two stores return the same voter shape, including legacy fields.
        const store = await fresh(t);
        const created = await store.create(voter(), email());
        assert.deepEqual(
          await store.byCredential("email", "ada@student.ubc.ca"),
          created,
        );
        assert.deepEqual(await store.byId("voter-1"), created);
        assert.equal(
          await store.byCredential("email", "sam@student.ubc.ca"),
          undefined,
        );
        assert.equal(await store.byId("nobody"), undefined);
      });

      test("upserts_and_deletes_a_password_for_an_email_voter", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), email());
        assert.equal(await store.getPassword("voter-1"), undefined);
        const first = { hash: "hash-1", setAt: AT };
        assert.equal(await store.upsertPassword("voter-1", first), 1);
        assert.deepEqual(await store.getPassword("voter-1"), first);
        const second = { hash: "hash-2", setAt: new Date(AT.getTime() + 1) };
        assert.equal(await store.upsertPassword("voter-1", second), 2);
        assert.deepEqual(await store.getPassword("voter-1"), second);
        await store.deletePassword("voter-1");
        await store.deletePassword("voter-1");
        assert.equal(await store.getPassword("voter-1"), undefined);
      });

      test("replace_password_sets_then_changes_and_advances_the_generation_it_was_given", async (t) => {
        const store = await fresh(t);
        const secondEmail = email("second@example.test");
        await store.create(voter({ sessionGeneration: 4 }), [
          email(),
          google(),
          secondEmail,
        ]);
        const first = { hash: "hash-1", setAt: AT };
        assert.deepEqual(await store.replacePassword("voter-1", first, 4), {
          status: "set",
          generation: 5,
          noticeAddresses: [email().value, secondEmail.value],
        });
        assert.deepEqual(await store.getPasswordWithGeneration("voter-1"), {
          ...first,
          sessionGeneration: 5,
        });
        const second = { hash: "hash-2", setAt: new Date(AT.getTime() + 1) };
        assert.deepEqual(await store.replacePassword("voter-1", second, 5), {
          status: "changed",
          generation: 6,
          noticeAddresses: [email().value, secondEmail.value],
        });
        assert.deepEqual(await store.getPassword("voter-1"), second);
      });

      test("replace_password_writes_nothing_under_a_stale_generation_or_without_an_email", async (t) => {
        const store = await fresh(t);
        const original = { hash: "original", setAt: AT };
        await store.create(voter(), email(), original);
        // A sign-out (or another change) committed after the session was read.
        await store.advanceSessionGeneration("voter-1");
        assert.deepEqual(
          await store.replacePassword(
            "voter-1",
            { hash: "late", setAt: AT },
            0,
          ),
          { status: "signed_out" },
        );
        assert.deepEqual(await store.getPasswordWithGeneration("voter-1"), {
          ...original,
          sessionGeneration: 1,
        });
        assert.deepEqual(
          await store.replacePassword("nobody", { hash: "x", setAt: AT }, 0),
          { status: "signed_out" },
        );

        await store.create(voter({ id: "provider-only" }), google());
        assert.deepEqual(
          await store.replacePassword(
            "provider-only",
            { hash: "x", setAt: AT },
            0,
          ),
          { status: "email_required" },
        );
        assert.equal(await store.getPassword("provider-only"), undefined);
        assert.equal(
          (await store.byId("provider-only"))?.sessionGeneration ?? 0,
          0,
        );
      });

      test("remove_password_advances_the_generation_only_when_one_was_held", async (t) => {
        const store = await fresh(t);
        await store.create(voter({ sessionGeneration: 2 }), email(), {
          hash: "hash-1",
          setAt: AT,
        });
        assert.deepEqual(await store.removePassword("voter-1", 1), {
          status: "signed_out",
        });
        assert.ok(await store.getPassword("voter-1"));
        assert.deepEqual(await store.removePassword("voter-1", 2), {
          status: "removed",
          generation: 3,
          noticeAddresses: [email().value],
        });
        assert.equal(await store.getPassword("voter-1"), undefined);
        assert.equal(
          await store.getPasswordWithGeneration("voter-1"),
          undefined,
        );
        assert.deepEqual(await store.removePassword("voter-1", 3), {
          status: "unchanged",
        });
        assert.equal((await store.byId("voter-1"))?.sessionGeneration, 3);
        assert.deepEqual(await store.removePassword("nobody", 0), {
          status: "signed_out",
        });
        // The address stays: a password is never a way in of its own.
        assert.equal((await store.byId("voter-1"))?.email, email().value);
      });

      test("a_password_write_that_cannot_advance_the_generation_writes_nothing", async (t) => {
        const store = await fresh(t);
        const generation = Number.MAX_SAFE_INTEGER;
        const original = { hash: "original", setAt: AT };
        await store.create(
          voter({ sessionGeneration: generation }),
          email(),
          original,
        );
        await assert.rejects(
          store.replacePassword(
            "voter-1",
            { hash: "replacement", setAt: AT },
            generation,
          ),
          /invalid voter session generation/,
        );
        await assert.rejects(
          store.removePassword("voter-1", generation),
          /invalid voter session generation/,
        );
        assert.deepEqual(await store.getPasswordWithGeneration("voter-1"), {
          ...original,
          sessionGeneration: generation,
        });
      });

      test("reads_the_password_with_its_current_session_generation", async (t) => {
        const store = await fresh(t);
        const password = { hash: "hash-1", setAt: AT };
        await store.create(voter(), email(), password);
        assert.equal(await store.getPasswordWithGeneration(null), undefined);
        const snapshot = await store.getPasswordWithGeneration("voter-1");
        await store.advanceSessionGeneration("voter-1");
        assert.deepEqual(snapshot, { ...password, sessionGeneration: 0 });
        assert.deepEqual(await store.getPasswordWithGeneration("voter-1"), {
          ...password,
          sessionGeneration: 1,
        });
      });

      test("rolls_back_a_password_change_when_the_next_generation_cannot_be_returned", async (t) => {
        const store = await fresh(t);
        const generation = Number.MAX_SAFE_INTEGER;
        const original = { hash: "original", setAt: AT };
        await store.create(
          voter({ sessionGeneration: generation }),
          email(),
          original,
        );
        await assert.rejects(
          store.upsertPassword("voter-1", { hash: "replacement", setAt: AT }),
          /invalid voter session generation/,
        );
        assert.deepEqual(await store.getPasswordWithGeneration("voter-1"), {
          ...original,
          sessionGeneration: generation,
        });
      });

      test("a_conflicting_email_leaves_no_new_account_or_password", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), email());
        await assert.rejects(
          store.create(voter({ id: "racer" }), email(), {
            hash: "pending",
            setAt: AT,
          }),
          CredentialTakenError,
        );
        assert.equal(await store.byId("racer"), undefined);
        assert.equal(await store.getPassword("racer"), undefined);
      });

      test("rehashes_only_if_the_verified_hash_is_current_and_preserves_set_at", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), email());
        const newHash = "rehashed";
        const changed = { hash: "changed", setAt: AT };
        await store.upsertPassword("voter-1", { hash: "original", setAt: AT });
        assert.equal(
          await store.rehashPassword("voter-1", "original", newHash),
          true,
        );
        assert.deepEqual(await store.getPassword("voter-1"), {
          hash: newHash,
          setAt: AT,
        });
        await store.upsertPassword("voter-1", changed);
        assert.equal(
          await store.rehashPassword("voter-1", newHash, "stale-rehash"),
          false,
        );
        assert.deepEqual(await store.getPassword("voter-1"), changed);
      });

      test("a_password_removed_between_read_and_rehash_stays_removed", async (t) => {
        // Sign-in read the hash and verified it; the password was removed
        // before the upgraded hash was written. The rehash must not bring it back.
        const store = await fresh(t);
        await store.create(voter(), email());
        await store.upsertPassword("voter-1", { hash: "original", setAt: AT });
        const read = await store.getPasswordWithGeneration("voter-1");
        assert.equal(read?.hash, "original");
        await store.deletePassword("voter-1");
        assert.equal(
          await store.rehashPassword("voter-1", "original", "rehashed"),
          false,
        );
        assert.equal(await store.getPassword("voter-1"), undefined);
        assert.equal(
          await store.getPasswordWithGeneration("voter-1"),
          undefined,
        );
      });

      test("only_detaching_the_last_email_drops_the_password", async (t) => {
        const store = await fresh(t);
        const alternate = email("alternate@example.test");
        const primary = email();
        await store.create(voter(), [primary, alternate, google()]);
        const password = { hash: "hash-1", setAt: AT };
        await store.upsertPassword("voter-1", password);
        await store.detach("voter-1", "email", alternate.value);
        assert.deepEqual(await store.getPassword("voter-1"), password);
        await store.detach("voter-1", "email", primary.value);
        assert.equal(await store.getPassword("voter-1"), undefined);
        assert.equal(
          await store.upsertPassword("voter-1", password),
          undefined,
        );
        assert.equal(await store.getPassword("voter-1"), undefined);
      });

      test("a_voter_reads_back_its_address_from_its_credential", async (t) => {
        // P8 (ADR-0033): the address is a credential the voter holds, not a
        // column of the voter, and `/api/me` still shows it — so every read
        // and every update hands it back, along with the assurance level.
        const store = await fresh(t);
        const created = await store.create(
          voter(),
          email("ada@student.ubc.ca"),
        );
        assert.equal(created.email, "ada@student.ubc.ca");
        assert.equal(created.assurance, "email");
        for (const read of [
          await store.byId("voter-1"),
          await store.byCredential("email", "ada@student.ubc.ca"),
          await store.setProofEmails("voter-1", true),
          await store.advanceSessionGeneration("voter-1"),
        ]) {
          assert.equal(read?.email, "ada@student.ubc.ca");
          assert.equal(read?.assurance, "email");
        }
      });

      test("an_address_on_the_written_voter_is_not_what_is_stored", async (t) => {
        // Only the credential says what the address is. A caller that hands
        // over a whole Voter, stale address and all, does not get to store it.
        const store = await fresh(t);
        const stale = { ...voter(), email: "old@student.ubc.ca" };
        const created = await store.create(stale, email("ada@student.ubc.ca"));
        assert.equal(created.email, "ada@student.ubc.ca");
        assert.equal(
          (await store.byId("voter-1"))?.email,
          "ada@student.ubc.ca",
        );
        assert.equal(
          await store.byCredential("email", "old@student.ubc.ca"),
          undefined,
        );
      });

      test("a_voter_with_no_community_reads_back_as_null_everywhere", async (t) => {
        // ADR-0030: no community is null — not undefined, not "", and not a
        // missing key — and every read and every update hands it back that
        // way, so a caller never has to know which store it is talking to.
        const store = await fresh(t);
        const created = await store.create(
          voter({ community: null }),
          email("jo@gmail.com"),
        );
        assert.equal(created.community, null);
        assert.deepEqual(
          await store.byCredential("email", "jo@gmail.com"),
          created,
        );
        assert.deepEqual(await store.byId("voter-1"), created);

        const optedIn = await store.setProofEmails("voter-1", true);
        assert.ok(optedIn && "community" in optedIn);
        assert.equal(optedIn.community, null);
        const signedOut = await store.advanceSessionGeneration("voter-1");
        assert.ok(signedOut && "community" in signedOut);
        assert.equal(signedOut.community, null);
        assert.equal((await store.byId("voter-1"))?.community, null);
      });

      test("a_new_voter_starts_in_generation_zero", async (t) => {
        const store = await fresh(t);
        const created = await store.create(voter(), email());
        assert.equal(created.sessionGeneration ?? 0, 0);
      });

      test("signing_out_advances_the_session_generation", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), email());
        const updated = await store.advanceSessionGeneration("voter-1");

        assert.equal(updated?.sessionGeneration, 1);
        assert.equal((await store.byId("voter-1"))?.sessionGeneration, 1);
      });

      test("repeated_sign_outs_each_advance_the_generation", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), email());
        const generations = [];
        for (let i = 0; i < 8; i += 1) {
          generations.push(
            (await store.advanceSessionGeneration("voter-1"))
              ?.sessionGeneration,
          );
        }
        assert.deepEqual(generations, [1, 2, 3, 4, 5, 6, 7, 8]);
        assert.equal((await store.byId("voter-1"))?.sessionGeneration, 8);
      });

      test("signing_out_touches_only_that_voter", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), email());
        await store.create(
          voter({ id: "voter-2" }),
          email("sam@student.ubc.ca"),
        );

        await store.advanceSessionGeneration("voter-1");
        assert.equal(
          (await store.byId("voter-2"))?.sessionGeneration,
          undefined,
        );
      });

      test("signing_out_an_unknown_voter_changes_nothing", async (t) => {
        const store = await fresh(t);
        assert.equal(await store.advanceSessionGeneration("nobody"), undefined);
      });

      test("one_voter_per_address", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), email());
        // By name: a first sign-in that loses a race recovers on exactly this.
        await assert.rejects(
          () => store.create(voter({ id: "voter-2" }), email()),
          CredentialTakenError,
        );
      });

      test("a_taken_credential_error_does_not_expose_the_address", async (t) => {
        const store = await fresh(t);
        const address = "private-address@example.test";
        await store.create(voter(), email(address));
        await assert.rejects(
          () => store.create(voter({ id: "voter-2" }), email(address)),
          (error: unknown) => {
            assert.ok(error instanceof CredentialTakenError);
            assert.ok(!String(error).includes(address));
            assert.ok(!error.stack?.includes(address));
            return true;
          },
        );
      });

      test("a_refused_credential_leaves_no_voter_behind", async (t) => {
        // Both or neither (ADR-0033). The voter row is written first, so a
        // store that does not write the pair as one leaves voter-2 standing
        // with no credential — a voter nothing can sign in as.
        const store = await fresh(t);
        await store.create(voter(), email());
        await assert.rejects(
          () => store.create(voter({ id: "voter-2" }), email()),
          CredentialTakenError,
        );
        assert.equal(await store.byId("voter-2"), undefined);
        assert.equal(
          (await store.byCredential("email", "ada@student.ubc.ca"))?.id,
          "voter-1",
        );
      });

      test("the_same_value_under_another_kind_is_another_credential", async (t) => {
        // The key is the pair: one string held as an address by one voter
        // and as a provider subject by another is two credentials.
        const store = await fresh(t);
        await store.create(voter(), email("same-value"));
        assert.equal(
          await store.byCredential("google", "same-value"),
          undefined,
        );
        await store.create(voter({ id: "voter-2" }), google("same-value"));
        assert.equal(
          (await store.byCredential("email", "same-value"))?.id,
          "voter-1",
        );
        assert.equal(
          (await store.byCredential("google", "same-value"))?.id,
          "voter-2",
        );
      });

      // ADR-0051 build step 2: several credentials, attach, detach, and the
      // level recomputed from what is held.

      test("a_voter_is_created_with_several_credentials_at_once", async (t) => {
        const store = await fresh(t);
        const created = await store.create(voter(), [
          google(),
          email("ada@gmail.com", { via: "google" }),
        ]);
        assert.equal(created.email, "ada@gmail.com");
        assert.equal(created.assurance, "provider");
        assert.deepEqual(await store.byId("voter-1"), created);
        assert.deepEqual(await store.byCredential("google", SUB), created);
        assert.deepEqual(
          await store.byCredential("email", "ada@gmail.com"),
          created,
        );
        assert.deepEqual(await store.credentials("voter-1"), [
          {
            kind: "email",
            value: "ada@gmail.com",
            verifiedAt: AT,
            params: { via: "google" },
          },
          { kind: "google", value: SUB, verifiedAt: AT, params: {} },
        ]);
      });

      test("a_provider_only_voter_has_no_address_and_provider_assurance", async (t) => {
        // D7: an account with no verified address may exist.
        const store = await fresh(t);
        const created = await store.create(
          voter({ community: null }),
          facebook(),
        );
        assert.equal(created.email, null);
        assert.equal(created.assurance, "provider");
        assert.deepEqual(await store.byId("voter-1"), created);
        assert.deepEqual(await store.byCredential("facebook", FB), created);
      });

      test("the_level_a_caller_states_is_not_what_is_stored", async (t) => {
        // As with the address: only the credentials say what the level is.
        const store = await fresh(t);
        const created = await store.create(voter({ assurance: "none" }), [
          email(),
        ]);
        assert.equal(created.assurance, "email");
        assert.equal((await store.byId("voter-1"))?.assurance, "email");
        const promoted = await store.create(
          voter({ id: "voter-2", assurance: "provider" }),
          email("sam@student.ubc.ca"),
        );
        assert.equal(promoted.assurance, "email");
        assert.equal((await store.byId("voter-2"))?.assurance, "email");
      });

      test("one_taken_credential_among_several_writes_nothing", async (t) => {
        // All or none: voter-2's Google credential must not survive the
        // refusal of the address that came with it.
        const store = await fresh(t);
        await store.create(voter(), email());
        await assert.rejects(
          () =>
            store.create(voter({ id: "voter-2" }), [
              google(),
              email("ada@student.ubc.ca"),
            ]),
          (error: unknown) =>
            error instanceof CredentialTakenError &&
            error.message.includes("email"),
        );
        assert.equal(await store.byId("voter-2"), undefined);
        assert.equal(await store.byCredential("google", SUB), undefined);
        assert.deepEqual(await store.credentials("voter-2"), []);
        // And the holder is untouched.
        assert.equal((await store.byId("voter-1"))?.assurance, "email");
        assert.equal((await store.credentials("voter-1")).length, 1);
        // The Google credential is still free.
        assert.equal(
          (await store.create(voter({ id: "voter-3" }), google())).id,
          "voter-3",
        );
      });

      test("a_create_with_no_credential_or_one_pair_twice_is_refused", async (t) => {
        const store = await fresh(t);
        await assert.rejects(() => store.create(voter(), []));
        await assert.rejects(() => store.create(voter(), [google(), google()]));
        assert.equal(await store.byId("voter-1"), undefined);
        assert.equal(await store.byCredential("google", SUB), undefined);
      });

      test("a_credential_of_a_kind_this_build_does_not_know_is_refused_on_write", async (t) => {
        const store = await fresh(t);
        const unknown = {
          kind: "telepathy",
          value: "x",
          verifiedAt: AT,
        } as unknown as Credential;
        await assert.rejects(
          () => store.create(voter(), [email(), unknown]),
          /unknown credential kind/,
        );
        assert.equal(await store.byId("voter-1"), undefined);
        await store.create(voter(), email());
        await assert.rejects(
          () => store.attach("voter-1", unknown),
          /unknown credential kind/,
        );
        assert.equal((await store.credentials("voter-1")).length, 1);
      });

      test("attaching_a_provider_raises_the_level_and_keeps_the_address", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), email());
        const attached = await store.attach("voter-1", google());
        assert.equal(attached?.assurance, "provider");
        assert.equal(attached?.email, "ada@student.ubc.ca");
        assert.deepEqual(await store.byId("voter-1"), attached);
        assert.deepEqual(await store.byCredential("google", SUB), attached);
        assert.deepEqual(
          (await store.credentials("voter-1")).map((c) => c.kind),
          ["email", "google"],
        );
      });

      test("attaching_an_address_to_a_provider_only_voter_gives_it_one", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), facebook());
        const attached = await store.attach("voter-1", email("ada@later.ca"));
        assert.equal(attached?.email, "ada@later.ca");
        // The higher level stays: an address is below a provider.
        assert.equal(attached?.assurance, "provider");
      });

      test("attaching_a_credential_another_voter_holds_is_refused", async (t) => {
        // D3: refused and explained; never moved, never merged.
        const store = await fresh(t);
        await store.create(voter(), email());
        await store.create(voter({ id: "voter-2" }), google());
        await assert.rejects(
          () => store.attach("voter-1", google()),
          CredentialTakenError,
        );
        await assert.rejects(
          () => store.attach("voter-2", email()),
          CredentialTakenError,
        );
        assert.equal((await store.byCredential("google", SUB))?.id, "voter-2");
        assert.equal((await store.byId("voter-1"))?.assurance, "email");
        assert.equal((await store.byId("voter-2"))?.email, null);
        assert.equal((await store.credentials("voter-1")).length, 1);
        assert.equal((await store.credentials("voter-2")).length, 1);
      });

      test("attaching_a_credential_the_voter_already_holds_changes_nothing", async (t) => {
        const store = await fresh(t);
        const created = await store.create(voter(), [email(), google()]);
        const later = new Date(AT.getTime() + 60_000);
        const again = await store.attach("voter-1", {
          ...google(),
          verifiedAt: later,
        });
        assert.deepEqual(again, await store.byId("voter-1"));
        assert.equal(again?.assurance, created.assurance);
        const held = await store.credentials("voter-1");
        assert.equal(held.length, 2);
        assert.equal(
          held.find((c) => c.kind === "google")?.verifiedAt.getTime(),
          AT.getTime(),
        );
      });

      test("attaching_to_an_unknown_voter_writes_nothing", async (t) => {
        const store = await fresh(t);
        assert.equal(await store.attach("nobody", google()), undefined);
        assert.equal(await store.byCredential("google", SUB), undefined);
        assert.deepEqual(await store.credentials("nobody"), []);
      });

      test("the_last_credential_cannot_be_detached", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), google());
        await assert.rejects(
          () => store.detach("voter-1", "google", SUB),
          LastCredentialError,
        );
        assert.equal((await store.byCredential("google", SUB))?.id, "voter-1");
        assert.equal((await store.byId("voter-1"))?.assurance, "provider");
      });

      test("detaching_recomputes_the_level_and_the_address", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), [email(), google()]);

        const noProvider = await store.detach("voter-1", "google", SUB);
        assert.equal(noProvider?.assurance, "email");
        assert.equal(noProvider?.email, "ada@student.ubc.ca");
        assert.deepEqual(await store.byId("voter-1"), noProvider);
        assert.equal(await store.byCredential("google", SUB), undefined);

        await store.attach("voter-1", facebook());
        const noAddress = await store.detach(
          "voter-1",
          "email",
          "ada@student.ubc.ca",
        );
        assert.equal(noAddress?.assurance, "provider");
        assert.equal(noAddress?.email, null);
        assert.deepEqual(await store.byId("voter-1"), noAddress);
        assert.deepEqual(
          (await store.credentials("voter-1")).map((c) => c.kind),
          ["facebook"],
        );
      });

      test("detaching_the_first_proved_address_shows_the_next_one", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), email("first@student.ubc.ca"));
        await store.attach("voter-1", {
          ...email("second@student.ubc.ca"),
          verifiedAt: new Date(AT.getTime() + 1_000),
        });
        assert.equal(
          (await store.byId("voter-1"))?.email,
          "first@student.ubc.ca",
        );
        const after = await store.detach(
          "voter-1",
          "email",
          "first@student.ubc.ca",
        );
        assert.equal(after?.email, "second@student.ubc.ca");
        assert.equal(after?.assurance, "email");
      });

      test("detaching_a_credential_the_voter_does_not_hold_is_refused", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), [email(), facebook()]);
        await store.create(voter({ id: "voter-2" }), [
          email("sam@student.ubc.ca"),
          google(),
        ]);
        // Held by another voter: theirs is never removed.
        await assert.rejects(
          () => store.detach("voter-1", "google", SUB),
          CredentialNotHeldError,
        );
        // Held by nobody.
        await assert.rejects(
          () => store.detach("voter-1", "google", "nobody's"),
          CredentialNotHeldError,
        );
        // The value held under another kind is another credential.
        await assert.rejects(
          () => store.detach("voter-1", "google", FB),
          CredentialNotHeldError,
        );
        assert.equal((await store.byCredential("google", SUB))?.id, "voter-2");
        assert.equal((await store.credentials("voter-1")).length, 2);
        assert.equal((await store.credentials("voter-2")).length, 2);
      });

      test("detaching_an_address_matches_it_as_byCredential_does", async (t) => {
        // The address is stored normalised; a differently-cased spelling of
        // it is the same credential, so detaching it removes the stored one
        // (and, as the voter's last address, its password).
        const store = await fresh(t);
        await store.create(voter(), [email(), google()]);
        await store.upsertPassword("voter-1", { hash: "hash-1", setAt: AT });
        const spelled = " ADA@Student.UBC.ca ";
        assert.equal(
          (await store.byCredential("email", spelled))?.id,
          "voter-1",
        );
        const after = await store.detach("voter-1", "email", spelled);
        assert.equal(after?.email, null);
        assert.equal(after?.assurance, "provider");
        assert.equal(
          await store.byCredential("email", "ada@student.ubc.ca"),
          undefined,
        );
        assert.deepEqual(
          (await store.credentials("voter-1")).map((c) => c.kind),
          ["google"],
        );
        assert.equal(await store.getPassword("voter-1"), undefined);
      });

      test("detaching_from_an_unknown_voter_changes_nothing", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), [email(), google()]);
        assert.equal(await store.detach("nobody", "google", SUB), undefined);
        assert.equal((await store.byCredential("google", SUB))?.id, "voter-1");
      });

      test("a_detached_credential_can_be_held_again", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), [email(), google()]);
        await store.detach("voter-1", "google", SUB);
        await store.create(voter({ id: "voter-2" }), google());
        assert.equal((await store.byCredential("google", SUB))?.id, "voter-2");
        await assert.rejects(
          () => store.detach("voter-1", "email", "ada@student.ubc.ca"),
          LastCredentialError,
        );
      });

      test("two_attaches_of_one_credential_at_once_give_it_to_one_voter", async (t) => {
        // The Postgres store also runs this with the two forced to overlap
        // at the credential's key (`pg-identity-stores.test.ts`).
        const store = await fresh(t);
        await store.create(voter(), email());
        await store.create(voter({ id: "voter-2" }), email("sam@x.ca"));
        const results = await Promise.allSettled([
          store.attach("voter-1", google()),
          store.attach("voter-2", google()),
        ]);
        const won = results.filter((r) => r.status === "fulfilled");
        const lost = results.flatMap((r) =>
          r.status === "rejected" ? [r.reason as unknown] : [],
        );
        assert.equal(won.length, 1);
        assert.equal(lost.length, 1);
        assert.ok(lost[0] instanceof CredentialTakenError);
        const holder = (await store.byCredential("google", SUB))?.id;
        assert.ok(holder === "voter-1" || holder === "voter-2");
        const other = holder === "voter-1" ? "voter-2" : "voter-1";
        assert.equal((await store.byId(holder))?.assurance, "provider");
        assert.equal((await store.byId(other))?.assurance, "email");
      });

      test("a_credential_reads_back_with_its_params", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), email("ada@gmail.com", { via: "google" }));
        const [held] = await store.credentials("voter-1");
        assert.deepEqual(held?.params, { via: "google" });
      });

      test("a_second_voter_under_an_existing_id_is_refused_but_not_as_a_taken_credential", async (t) => {
        // CredentialTakenError means "this person already has a voter", and
        // sign-in answers it by signing them in as that voter. A clash on the
        // id alone is a different fault, and must not be read as one.
        const store = await fresh(t);
        await store.create(voter(), email());
        await assert.rejects(
          () => store.create(voter(), email("sam@student.ubc.ca")),
          (error: unknown) =>
            error instanceof Error && !(error instanceof CredentialTakenError),
        );
        // And the attempt changed nobody.
        assert.equal(
          (await store.byId("voter-1"))?.email,
          "ada@student.ubc.ca",
        );
        assert.equal(
          await store.byCredential("email", "sam@student.ubc.ca"),
          undefined,
        );
      });

      test("a_repeat_of_both_id_and_address_is_a_taken_credential", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), email());
        await assert.rejects(
          () => store.create(voter(), email()),
          CredentialTakenError,
        );
      });

      test("the_opt_in_can_be_turned_on_and_off_again", async (t) => {
        const store = await fresh(t);
        await store.create(voter(), email());
        assert.equal(
          (await store.setProofEmails("voter-1", true))?.proofEmailsOptIn,
          true,
        );
        assert.equal(
          (await store.setProofEmails("voter-1", false))?.proofEmailsOptIn,
          false,
        );
        assert.equal(await store.setProofEmails("nobody", true), undefined);
      });
    },
  );
}

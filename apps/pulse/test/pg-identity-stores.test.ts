import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DomainAllowlist,
  StaticDomainSource,
} from "../src/identity/allowlist.js";
import { migrate } from "../src/db/migrate.js";
import { ClaimService, hashToken } from "../src/identity/claim.js";
import { ConsoleMailer } from "../src/identity/mailer.js";
import { parseEmail } from "../src/identity/email.js";
import {
  PostgresClaimStore,
  PostgresDomainSource,
  PostgresVoterStore,
  allowDomain,
} from "../src/identity/pg-store.js";
import type { Pool, PoolClient } from "pg";
import {
  CredentialTakenError,
  LastCredentialError,
  type Credential,
  type NewVoter,
  type PendingClaim,
  type Voter,
} from "../src/identity/store.js";
import { claimStoreConformance } from "./conformance/claim-store.js";
import { voterStoreConformance } from "./conformance/voter-store.js";
import { atBarrier } from "./support/barrier.js";
import {
  databaseSkip,
  migratedSchema,
  throwawaySchema,
} from "./support/database.js";

// The Postgres identity stores, held to the suites every implementation runs.
voterStoreConformance(
  "postgres",
  async (_clock, t) => new PostgresVoterStore(await migratedSchema(t)),
  { skip: databaseSkip },
);
claimStoreConformance(
  "postgres",
  async (_clock, t) => {
    const pool = await migratedSchema(t);
    return {
      claims: new PostgresClaimStore(pool),
      voters: new PostgresVoterStore(pool),
    };
  },
  { skip: databaseSkip },
);

// What only a database store can get wrong.

const AT = new Date("2026-09-11T12:00:00.123Z");
const SIGNUP_EMAIL = "signup@example.test";

function signupService(pool: Pool) {
  const voters = new PostgresVoterStore(pool);
  const claims = new PostgresClaimStore(pool);
  const mailer = new ConsoleMailer(() => {});
  const service = new ClaimService(
    {
      membership: new DomainAllowlist(new StaticDomainSource([])),
      voters,
      claims,
      mailer,
      linkFor: (token) => `https://pulse.test/confirm?token=${token}`,
    },
    { clock: () => AT },
  );
  const request = async (cookie: string, hash: string) => {
    const result = await service.requestLink(SIGNUP_EMAIL, {
      proofEmailsOptIn: true,
      signup: {
        password: "Midnight train at 7",
        binding: hashToken(cookie),
        hasher: { hash: async () => hash },
      },
    });
    assert.equal(result.status, "sent");
    const email = mailer.lastTo(SIGNUP_EMAIL);
    assert.ok(email);
    const token = new URL(email.body).searchParams.get("token");
    assert.ok(token);
    return token;
  };
  return { voters, claims, mailer, service, request };
}

for (const path of ["new", "existing", "owner"] as const) {
  test(
    `postgres_${path}_signup_rolls_back_the_claim_spend_on_write_failure_then_retries_once`,
    { skip: databaseSkip },
    async (t) => {
      const pool = await migratedSchema(t);
      const { voters, claims, mailer, service, request } = signupService(pool);
      if (path !== "new") {
        await voters.create(
          {
            id: "existing",
            community: null,
            assurance: "email",
            claimedAt: AT,
            proofEmailsOptIn: false,
          },
          { kind: "email", value: SIGNUP_EMAIL, verifiedAt: AT },
          { hash: "old-password-hash", setAt: AT },
        );
      }
      const cookie = "signup-cookie";
      const token = await request(cookie, "new-password-hash");
      const tokenHash = hashToken(token);
      const options = {
        cookie,
        ...(path === "owner" && { ownerEmail: SIGNUP_EMAIL }),
      };
      const table = path === "owner" ? "voter" : "voter_password";
      // NOT VALID leaves existing data alone and rejects the new write.
      await pool.query(
        `alter table ${table} add constraint fail_signup check (false) not valid`,
      );
      await assert.rejects(service.redeem(token, options), {
        code: "23514",
        constraint: "fail_signup",
      });
      assert.equal(await claims.wasUsed(tokenHash), false);
      assert.equal((await service.inspect(token, options)).status, "live");
      const beforeRetry = await voters.byCredential("email", SIGNUP_EMAIL);
      if (path === "new") assert.equal(beforeRetry, undefined);
      else {
        assert.equal(beforeRetry?.proofEmailsOptIn, false);
        assert.deepEqual(await voters.getPasswordWithGeneration("existing"), {
          hash: "old-password-hash",
          setAt: AT,
          sessionGeneration: 0,
        });
      }
      assert.equal(mailer.sent.length, 1);

      await pool.query(`alter table ${table} drop constraint fail_signup`);
      const result = await service.redeem(token, options);
      assert.equal(result.status, "signed_in");
      assert.equal(result.firstTime, path === "new");
      assert.equal(result.password, path === "owner" ? "owner" : "saved");
      assert.equal(result.voter.proofEmailsOptIn, true);
      assert.deepEqual(
        await voters.getPasswordWithGeneration(result.voter.id),
        {
          hash: path === "owner" ? "old-password-hash" : "new-password-hash",
          setAt: AT,
          sessionGeneration: path === "existing" ? 1 : 0,
        },
      );
      assert.equal(await claims.byTokenHash(tokenHash), undefined);
      assert.deepEqual((await pool.query("select * from used_claim")).rows, [
        { token_hash: tokenHash, used_at: AT },
      ]);
      assert.deepEqual(await service.redeem(token, options), {
        status: "already_used",
      });
      assert.equal(
        mailer.sent.filter(({ kind }) => kind === "account-notice").length,
        path === "existing" ? 1 : 0,
      );
    },
  );
}

test(
  "postgres_overlapping_signup_confirmations_use_the_winning_account",
  { skip: databaseSkip },
  async (t) => {
    const pool = await migratedSchema(t);
    const { voters, claims, service, request } = signupService(pool);
    const first = await request("first", "first-hash");
    const second = await request("second", "second-hash");
    const results = await atBarrier(
      pool,
      "lock table voter_credential in share mode",
      [],
      2,
      () =>
        Promise.all([
          service.redeem(first, { cookie: "first" }),
          service.redeem(second, { cookie: "second" }),
        ]),
      /insert into voter_credential/,
    );
    const account = await voters.byCredential("email", SIGNUP_EMAIL);
    assert.ok(account);
    for (const [i, result] of results.entries()) {
      assert.equal(result.status, "signed_in");
      assert.equal(result.password, "saved");
      assert.equal(result.voter.id, account.id);
      assert.equal(
        await claims.wasUsed(hashToken(i === 0 ? first : second)),
        true,
      );
    }
    assert.deepEqual(
      results
        .map((result) => result.status === "signed_in" && result.firstTime)
        .sort(),
      [false, true],
    );
    assert.deepEqual(await voters.getPasswordWithGeneration(account.id), {
      hash:
        results[0]?.status === "signed_in" && results[0].firstTime
          ? "second-hash"
          : "first-hash",
      setAt: AT,
      sessionGeneration: 1,
    });
  },
);

for (const cap of ["link", "signup"] as const) {
  test(
    `overlapping_postgres_${cap}_claims_respect_the_live_cap`,
    { skip: databaseSkip },
    async (t) => {
      const pool = await migratedSchema(t);
      const store = new PostgresClaimStore(pool);
      const maxLive = 2;
      const contenders = 6;
      const claim: PendingClaim = {
        tokenHash: "hash-1",
        kind: "email",
        subject: "ada@student.ubc.ca",
        community: null,
        proofEmailsOptIn: false,
        createdAt: AT,
        expiresAt: new Date(AT.getTime() + 15 * 60_000),
      };
      const key = JSON.stringify([
        "pending_claim",
        claim.kind,
        claim.subject,
        cap,
      ]);
      const results = await atBarrier(
        pool,
        "select pg_advisory_xact_lock(hashtextextended($1, 0))",
        [key],
        contenders,
        () =>
          Promise.all(
            Array.from({ length: contenders }, (_, i) => {
              const pending = { ...claim, tokenHash: `hash-${i}` };
              return cap === "signup"
                ? new PostgresClaimStore(pool).reserveSignup(
                    pending,
                    "cookie-hash",
                    maxLive,
                  )
                : store.putIfBelowCap(pending, maxLive);
            }),
          ),
        /select pg_advisory_xact_lock/,
      );
      assert.equal(results.filter(Boolean).length, maxLive);
      if (cap === "signup") {
        for (const [i, reserved] of results.entries()) {
          assert.equal(await store.byTokenHash(`hash-${i}`), undefined);
          assert.equal(
            await store.commitSignupHash(`hash-${i}`, "password-hash", AT),
            reserved,
          );
        }
      }
      assert.equal(
        (await store.liveFor(claim.kind, claim.subject, AT, cap)).length,
        maxLive,
      );
    },
  );
}

test(
  "eight_spends_of_one_link_at_once_are_one_spend",
  { skip: databaseSkip },
  async (t) => {
    // Eight real spends rarely overlap on their own, and a read-then-write
    // store passes when they run one after another. So queue all eight behind
    // a hold on the link's row, then let go: only a store that checks and
    // spends in one step answers true exactly once.
    const pool = await migratedSchema(t);
    const store = new PostgresClaimStore(pool);
    await store.putIfBelowCap(
      {
        tokenHash: "hash-1",
        kind: "email",
        subject: "ada@student.ubc.ca",
        community: "ubc-students",
        proofEmailsOptIn: false,
        createdAt: AT,
        expiresAt: new Date(AT.getTime() + 15 * 60_000),
      },
      1,
    );

    const hold = await pool.connect();
    try {
      await hold.query("begin");
      await hold.query(
        "select 1 from pending_claim where token_hash = 'hash-1' for update",
      );
      const holdPid = await backendPid(hold);
      const spends = Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          store.markUsed("hash-1", new Date(AT.getTime() + i)),
        ),
      );
      await until(async () => (await blockedBy(pool, holdPid)) >= 8);
      await hold.query("commit");
      assert.equal((await spends).filter((spent) => spent).length, 1);
    } finally {
      await hold.query("rollback").catch(() => null);
      hold.release();
    }
  },
);

test(
  "eight_overlapping_sign_outs_each_advance_the_generation",
  { skip: databaseSkip },
  async (t) => {
    // Promise.all alone does not prove overlap: eight updates can run one at a
    // time and still return generations 1..8. Hold the voter row from another
    // connection until Postgres reports all eight updates waiting in the lock
    // chain, then release them together.
    const pool = await migratedSchema(t);
    const store = new PostgresVoterStore(pool);
    await store.create(newVoter("voter-1"), ADA);

    const hold = await pool.connect();
    try {
      await hold.query("begin");
      await hold.query("select 1 from voter where id = 'voter-1' for update");
      const holdPid = await backendPid(hold);
      const updates = Promise.all(
        Array.from({ length: 8 }, () =>
          store.advanceSessionGeneration("voter-1"),
        ),
      );
      await until(async () => (await blockedBy(pool, holdPid)) >= 8);
      await hold.query("commit");

      assert.deepEqual(
        (await updates)
          .map((voter) => voter?.sessionGeneration)
          .sort((a, b) => (a ?? 0) - (b ?? 0)),
        [1, 2, 3, 4, 5, 6, 7, 8],
      );
      assert.equal((await store.byId("voter-1"))?.sessionGeneration, 8);
    } finally {
      await hold.query("rollback").catch(() => null);
      hold.release();
    }
  },
);

test(
  "a_voter_created_already_signed_out_keeps_that_moment",
  { skip: databaseSkip },
  async (t) => {
    const store = new PostgresVoterStore(await migratedSchema(t));
    const signedOut = new Date(AT.getTime() + 1_000);
    await store.create(newVoter("voter-1", { sessionsValidFrom: signedOut }), {
      kind: "email",
      value: "ada@student.ubc.ca",
      verifiedAt: AT,
    });
    assert.equal(
      (await store.byId("voter-1"))?.sessionsValidFrom?.getTime(),
      signedOut.getTime(),
    );
  },
);

function newVoter(id: string, overrides: Partial<NewVoter> = {}): NewVoter {
  return {
    id,
    community: "ubc-students",
    assurance: "email",
    claimedAt: AT,
    proofEmailsOptIn: false,
    ...overrides,
  };
}

const ADA: Credential = {
  kind: "email",
  value: "ada@student.ubc.ca",
  verifiedAt: AT,
};

test(
  "two_first_sign_ins_for_one_address_at_once_make_one_voter",
  { skip: databaseSkip },
  async (t) => {
    // Race 2 of #158, now across two tables (ADR-0033). Two creates for one
    // credential rarely overlap on their own, and a store that checks before
    // it writes passes when they run one after another. So hold the
    // credential's key in an open transaction — both creates then wait on it
    // — and let go: only a store whose uniqueness lives in the credential's
    // key, and that names the loser's failure, ends with one voter and one
    // CredentialTakenError.
    const pool = await migratedSchema(t);
    const store = new PostgresVoterStore(pool);

    const hold = await pool.connect();
    try {
      await hold.query("begin");
      await hold.query(
        "insert into voter" +
          " (id, community, assurance, claimed_at, proof_emails_opt_in," +
          " session_generation) values ('holder', null, 'email', $1, false, 0)",
        [AT],
      );
      await hold.query(
        "insert into voter_credential (kind, value, voter_id, verified_at)" +
          " values ('email', $1, 'holder', $2)",
        [ADA.value, AT],
      );
      const holdPid = await backendPid(hold);
      const creates = Promise.allSettled([
        store.create(newVoter("voter-a"), ADA),
        store.create(newVoter("voter-b"), ADA),
      ]);
      await until(async () => (await blockedBy(pool, holdPid)) >= 2);
      // Rolled back, not committed: the key is free again, and the two
      // waiting creates now race each other for it.
      await hold.query("rollback");

      const results = await creates;
      const won = results.flatMap((r) =>
        r.status === "fulfilled" ? [r.value] : [],
      );
      const lost = results.flatMap((r) =>
        r.status === "rejected" ? [r.reason as unknown] : [],
      );
      assert.equal(won.length, 1);
      assert.equal(lost.length, 1);
      assert.ok(
        lost[0] instanceof CredentialTakenError,
        `the loser failed with ${String(lost[0])}`,
      );

      const winner = won[0];
      assert.ok(winner);
      assert.equal(
        (await store.byCredential("email", ADA.value))?.id,
        winner.id,
      );
      // And the loser's voter row went with its refused credential.
      const { rows } = await pool.query<{ id: string }>(
        "select id from voter order by id",
      );
      assert.deepEqual(
        rows.map((row) => row.id),
        [winner.id],
      );
    } finally {
      await hold.query("rollback").catch(() => null);
      hold.release();
    }
  },
);

test(
  "a_credential_the_database_refuses_leaves_no_voter_behind",
  { skip: databaseSkip },
  async (t) => {
    // Atomicity forced from the credential side by something other than a
    // taken key: jsonb cannot hold a NUL character, so the credential insert
    // fails after the voter insert has succeeded. Only a store that writes
    // the two in one transaction is left with no voter-1.
    const pool = await migratedSchema(t);
    const store = new PostgresVoterStore(pool);
    await assert.rejects(() =>
      store.create(newVoter("voter-1"), {
        ...ADA,
        params: { vouchedBy: "\u0000" },
      }),
    );
    assert.equal(await store.byId("voter-1"), undefined);
    const { rows } = await pool.query("select id from voter");
    assert.equal(rows.length, 0);
    assert.equal(await store.byCredential("email", ADA.value), undefined);
  },
);

test(
  "a_voter_with_no_credential_is_a_voter_with_no_address",
  { skip: databaseSkip },
  async (t) => {
    // Deliberately representable (ADR-0033): a public-link or anonymous
    // voter (P10) is a voter row with no credential. Nothing in pulse writes
    // one yet, so it is written here by hand — and every read must hand it
    // back with `email: null` rather than fail or invent an address.
    const pool = await migratedSchema(t);
    await pool.query(
      "insert into voter" +
        " (id, community, assurance, claimed_at, proof_emails_opt_in," +
        " session_generation) values ('guest', null, 'link', $1, false, 0)",
      [AT],
    );
    const store = new PostgresVoterStore(pool);
    const guest = await store.byId("guest");
    assert.deepEqual(guest, {
      id: "guest",
      email: null,
      community: null,
      assurance: "link",
      claimedAt: AT,
      proofEmailsOptIn: false,
    });
    assert.equal((await store.advanceSessionGeneration("guest"))?.email, null);
  },
);

test(
  "a_credential_that_is_not_an_email_is_never_shown_as_the_address",
  { skip: databaseSkip },
  async (t) => {
    // P10/P11 will add kinds like `in_person`, whose value is who vouched,
    // not where to send mail. Only an `email` credential is an address:
    // anything else read back as one would put the vouch on /api/me and
    // address proof-of-action mail to it.
    const pool = await migratedSchema(t);
    await pool.query(
      "insert into voter" +
        " (id, community, assurance, claimed_at, proof_emails_opt_in," +
        " session_generation) values ('met', null, 'link', $1, false, 0)",
      [AT],
    );
    await pool.query(
      "insert into voter_credential (kind, value, voter_id, verified_at)" +
        " values ('in_person', 'vouched-by-voter-7', 'met', $1)",
      [AT],
    );
    const store = new PostgresVoterStore(pool);
    assert.equal((await store.byId("met"))?.email, null);
  },
);

test(
  "an_assurance_word_this_build_does_not_know_is_refused",
  { skip: databaseSkip },
  async (t) => {
    // Levels are words with the order in code. A word the code does not know
    // — written by a newer build, say — must not be read as some level it is
    // not.
    const pool = await migratedSchema(t);
    await pool.query(
      "insert into voter" +
        " (id, community, assurance, claimed_at, proof_emails_opt_in," +
        " session_generation) values ('v', null, 'telepathy', $1, false, 0)",
      [AT],
    );
    await assert.rejects(
      () => new PostgresVoterStore(pool).byId("v"),
      /unknown assurance level/,
    );
  },
);

test(
  "a_domain_row_typed_by_hand_in_mixed_case_still_names_its_community",
  { skip: databaseSkip },
  async (t) => {
    // The allowlist is managed by inserts, not only through allowDomain. A
    // row typed by hand must work the same as one written through it.
    const pool = await migratedSchema(t);
    await pool.query(
      "insert into community (id, label) values ('ubc-students', 'ubc-students')",
    );
    await pool.query(
      "insert into allowed_domain (community, domain, include_subdomains)" +
        " values ('ubc-students', $1, false)",
      ["\t Student.UBC.ca \n"],
    );
    const allowlist = new DomainAllowlist(new PostgresDomainSource(pool));
    const ada = await allowlist.memberships(parseEmail("ada@student.ubc.ca"));
    assert.deepEqual(
      ada.map((m) => m.community),
      ["ubc-students"],
    );
  },
);

// ADR-0051 build step 2: what only the database store can get wrong about
// several credentials, attach and detach.

const GOOGLE: Credential = {
  kind: "google",
  value: "109876543210987654321",
  verifiedAt: AT,
  params: {},
};

test(
  "a_second_credential_the_database_refuses_leaves_nothing_behind",
  { skip: databaseSkip },
  async (t) => {
    // All or none across several credentials, forced by something other
    // than a taken key: the first insert succeeds, the second cannot hold a
    // NUL in jsonb, so only one transaction for the whole create is clean.
    const pool = await migratedSchema(t);
    const store = new PostgresVoterStore(pool);
    await assert.rejects(() =>
      store.create(newVoter("voter-1"), [
        GOOGLE,
        { ...ADA, params: { via: "\u0000" } },
      ]),
    );
    assert.equal(await store.byId("voter-1"), undefined);
    const { rows } = await pool.query("select 1 from voter_credential");
    assert.equal(rows.length, 0);
  },
);

test(
  "a_credential_kind_this_build_does_not_know_is_refused_on_read",
  { skip: databaseSkip },
  async (t) => {
    // Written by a newer build, say. Reading it, or recomputing a level from
    // it, must refuse rather than rank it as something it is not.
    const pool = await migratedSchema(t);
    const store = new PostgresVoterStore(pool);
    await store.create(newVoter("voter-1"), ADA);
    await pool.query(
      "insert into voter_credential (kind, value, voter_id, verified_at)" +
        " values ('telepathy', 'x', 'voter-1', $1)",
      [AT],
    );
    await assert.rejects(
      () => store.credentials("voter-1"),
      /unknown credential kind/,
    );
    await assert.rejects(
      () => store.attach("voter-1", GOOGLE),
      /unknown credential kind/,
    );
    // The refused attach rolled back with its recompute.
    assert.equal(await store.byCredential("google", GOOGLE.value), undefined);
    await assert.rejects(
      () => store.detach("voter-1", "email", ADA.value),
      /unknown credential kind/,
    );
    assert.equal((await store.byCredential("email", ADA.value))?.id, "voter-1");
    assert.equal((await store.byId("voter-1"))?.assurance, "email");
  },
);

test(
  "two_attaches_of_one_credential_at_once_give_it_to_one_voter",
  { skip: databaseSkip },
  async (t) => {
    // Two voters connecting the same Google account at once. Hold the
    // credential's key in an open transaction so both attaches provably wait
    // on it, then roll it back: the two now race each other for the key, and
    // only a store whose check is the key itself ends with one holder and one
    // CredentialTakenError — not a crash on an aborted transaction.
    const pool = await migratedSchema(t);
    const store = new PostgresVoterStore(pool);
    await store.create(newVoter("voter-a"), ADA);
    await store.create(newVoter("voter-b"), {
      ...ADA,
      value: "sam@student.ubc.ca",
    });

    const hold = await pool.connect();
    try {
      await hold.query("begin");
      await hold.query(
        "insert into voter" +
          " (id, community, assurance, claimed_at, proof_emails_opt_in," +
          " session_generation) values ('holder', null, 'provider', $1, false, 0)",
        [AT],
      );
      await hold.query(
        "insert into voter_credential (kind, value, voter_id, verified_at)" +
          " values ('google', $1, 'holder', $2)",
        [GOOGLE.value, AT],
      );
      const holdPid = await backendPid(hold);
      const attaches = Promise.allSettled([
        store.attach("voter-a", GOOGLE),
        store.attach("voter-b", GOOGLE),
      ]);
      await until(async () => (await blockedBy(pool, holdPid)) >= 2);
      await hold.query("rollback");

      const results = await attaches;
      const won = results.flatMap((r) =>
        r.status === "fulfilled" ? [r.value] : [],
      );
      const lost = results.flatMap((r) =>
        r.status === "rejected" ? [r.reason as unknown] : [],
      );
      assert.equal(won.length, 1);
      assert.equal(lost.length, 1);
      assert.ok(
        lost[0] instanceof CredentialTakenError,
        `the loser failed with ${String(lost[0])}`,
      );
      const winner = won[0];
      assert.ok(winner);
      assert.equal(winner.assurance, "provider");
      assert.equal(
        (await store.byCredential("google", GOOGLE.value))?.id,
        winner.id,
      );
      const loser = winner.id === "voter-a" ? "voter-b" : "voter-a";
      assert.equal((await store.byId(loser))?.assurance, "email");
      assert.equal((await store.credentials(loser)).length, 1);
    } finally {
      await hold.query("rollback").catch(() => null);
      hold.release();
    }
  },
);

test(
  "two_detaches_of_a_voters_last_two_credentials_at_once_leave_one",
  { skip: databaseSkip },
  async (t) => {
    // Each detach alone sees two credentials and may remove one; run side by
    // side on stale reads, both would, leaving an account nothing can sign
    // in as. Hold the voter's row so both provably queue on it, then let go.
    const pool = await migratedSchema(t);
    const store = new PostgresVoterStore(pool);
    await store.create(newVoter("voter-1"), [ADA, GOOGLE]);

    const hold = await pool.connect();
    try {
      await hold.query("begin");
      await hold.query("select 1 from voter where id = 'voter-1' for update");
      const holdPid = await backendPid(hold);
      const detaches = Promise.allSettled([
        store.detach("voter-1", "email", ADA.value),
        store.detach("voter-1", "google", GOOGLE.value),
      ]);
      await until(async () => (await blockedBy(pool, holdPid)) >= 2);
      await hold.query("commit");

      const results = await detaches;
      const won = results.flatMap((r) =>
        r.status === "fulfilled" ? [r.value] : [],
      );
      const lost = results.flatMap((r) =>
        r.status === "rejected" ? [r.reason as unknown] : [],
      );
      assert.equal(won.length, 1);
      assert.equal(lost.length, 1);
      assert.ok(
        lost[0] instanceof LastCredentialError,
        `the loser failed with ${String(lost[0])}`,
      );
      const left = await store.credentials("voter-1");
      assert.equal(left.length, 1);
      // The stored level is the one the surviving credential confers.
      const expected = left[0]?.kind === "google" ? "provider" : "email";
      assert.equal((await store.byId("voter-1"))?.assurance, expected);
      assert.equal(won[0]?.assurance, expected);
    } finally {
      await hold.query("rollback").catch(() => null);
      hold.release();
    }
  },
);

test(
  "a_failed_initial_password_insert_rolls_back_the_voter_and_email",
  { skip: databaseSkip },
  async (t) => {
    const pool = await migratedSchema(t);
    const store = new PostgresVoterStore(pool);
    await pool.query(
      "alter table voter_password add check (hash <> 'refused')",
    );
    await assert.rejects(
      store.create(newVoter("voter-1"), ADA, { hash: "refused", setAt: AT }),
      { code: "23514" },
    );
    assert.equal(await store.byId("voter-1"), undefined);
    assert.equal(await store.byCredential("email", ADA.value), undefined);
  },
);

for (const first of ["detach", "upsertPassword"] as const) {
  test(
    `a_password_write_queued_${first === "detach" ? "behind" : "ahead_of"}_detaching_the_last_address_leaves_no_password`,
    { skip: databaseSkip },
    async (t) => {
      // A password belongs only to a voter with an address (ADR-0052). The
      // write checks for an address and then inserts; detach removes the
      // address and then the password. Without the voter's row lock in both,
      // a write that saw the address could commit after detach deleted, and
      // leave a password nothing can sign in with. Hold the voter's row so
      // both provably queue on it in a chosen order, then let go.
      const pool = await migratedSchema(t);
      const store = new PostgresVoterStore(pool);
      await store.create(newVoter("voter-1"), [ADA, GOOGLE]);
      const password = { hash: "hash-1", setAt: AT };

      const hold = await pool.connect();
      let detached: Promise<Voter | undefined> | undefined;
      let written: Promise<number | undefined> | undefined;
      try {
        await hold.query("begin");
        await hold.query("select 1 from voter where id = 'voter-1' for update");
        const holdPid = await backendPid(hold);
        const start = {
          detach: () => {
            detached = store.detach("voter-1", "email", ADA.value);
          },
          upsertPassword: () => {
            written = store.upsertPassword("voter-1", password);
          },
        };
        start[first]();
        await until(async () => (await blockedBy(pool, holdPid)) >= 1);
        start[first === "detach" ? "upsertPassword" : "detach"]();
        await until(async () => (await blockedBy(pool, holdPid)) >= 2);
        await hold.query("commit");

        assert.equal((await detached)?.email, null);
        // Behind the detach it finds no address; ahead of it, it wrote one
        // that the detach then removed.
        assert.equal(await written, first === "upsertPassword" ? 1 : undefined);
        assert.equal(await store.getPassword("voter-1"), undefined);
        assert.deepEqual(
          (await pool.query("select voter_id from voter_password")).rows,
          [],
        );
      } finally {
        await hold.query("rollback").catch(() => null);
        hold.release();
        await Promise.allSettled([detached, written]);
      }
    },
  );
}

for (const write of ["replacePassword", "removePassword"] as const) {
  test(
    `a_${write}_queued_behind_a_sign_out_writes_nothing_and_reports_signed_out`,
    { skip: databaseSkip },
    async (t) => {
      // ADR-0052 decision 7: the write runs only under the generation the
      // request's session carries. A sign-out everywhere that commits first
      // advances it, and the password write behind it must neither change
      // the password nor advance again (which would let the session be
      // re-issued past the sign-out). Hold the voter's row so both queue on it.
      const pool = await migratedSchema(t);
      const store = new PostgresVoterStore(pool);
      const original = { hash: "original", setAt: AT };
      await store.create(newVoter("voter-1"), ADA, original);

      const hold = await pool.connect();
      let signedOut: Promise<Voter | undefined> | undefined;
      let written: Promise<unknown> | undefined;
      try {
        await hold.query("begin");
        await hold.query("select 1 from voter where id = 'voter-1' for update");
        const holdPid = await backendPid(hold);
        signedOut = store.advanceSessionGeneration("voter-1");
        await until(async () => (await blockedBy(pool, holdPid)) >= 1);
        written =
          write === "replacePassword"
            ? store.replacePassword("voter-1", { hash: "late", setAt: AT }, 0)
            : store.removePassword("voter-1", 0);
        await until(async () => (await blockedBy(pool, holdPid)) >= 2);
        await hold.query("commit");

        assert.equal((await signedOut)?.sessionGeneration, 1);
        assert.deepEqual(await written, { status: "signed_out" });
        assert.deepEqual(await store.getPasswordWithGeneration("voter-1"), {
          ...original,
          sessionGeneration: 1,
        });
      } finally {
        await hold.query("rollback").catch(() => null);
        hold.release();
        await Promise.allSettled([signedOut, written]);
      }
    },
  );
}

async function backendPid(client: PoolClient): Promise<number> {
  const { rows } = await client.query<{ pid: number }>(
    "select pg_backend_pid() as pid",
  );
  return rows[0]?.pid ?? -1;
}

/**
 * How many sessions are waiting behind the session `pid`, directly or in a
 * chain. Waiters for one row queue on each other — only the first names the
 * holder as its blocker — so this follows the chain. Asked of Postgres
 * directly, so other runs sharing the database are never counted.
 */
async function blockedBy(pool: Pool, pid: number): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    "with recursive waiting(pid) as (" +
      " select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))" +
      " union" +
      " select a.pid from pg_stat_activity a join waiting w" +
      " on w.pid = any(pg_blocking_pids(a.pid))" +
      ") select count(*)::int as n from waiting",
    [pid],
  );
  return rows[0]?.n ?? 0;
}

async function until(ready: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test(
  "two_communities_on_one_domain_both_come_back_from_the_table",
  { skip: databaseSkip },
  async (t) => {
    // The (community, domain) key is what lets this happen at all (ADR-0023);
    // the picker (P2) is only reachable if the table hands both rows over.
    const pool = await migratedSchema(t);
    await allowDomain(pool, { community: "ubc-staff", domain: "ubc.ca" });
    await allowDomain(pool, { community: "ubc-alumni", domain: "ubc.ca" });
    const allowlist = new DomainAllowlist(new PostgresDomainSource(pool));

    const found = await allowlist.memberships(parseEmail("ada@ubc.ca"));
    assert.deepEqual(
      found.map((m) => m.community),
      ["ubc-alumni", "ubc-staff"],
    );
  },
);

test(
  "a_domain_row_names_its_community_through_the_allowlist",
  { skip: databaseSkip },
  async (t) => {
    // The whole point of the table: the community decided by a row, read by the
    // same DomainAllowlist the sign-in flow uses.
    const pool = await migratedSchema(t);
    await allowDomain(pool, {
      community: "ubc-students",
      domain: "student.ubc.ca",
    });
    const allowlist = new DomainAllowlist(new PostgresDomainSource(pool));

    const ada = await allowlist.memberships(parseEmail("ada@student.ubc.ca"));
    assert.deepEqual(
      ada.map((m) => m.community),
      ["ubc-students"],
    );
    assert.deepEqual(
      await allowlist.memberships(parseEmail("ada@gmail.com")),
      [],
    );
  },
);

test(
  "allowed_domains_read_back_normalised_and_adding_one_twice_updates_it",
  { skip: databaseSkip },
  async (t) => {
    const pool = await migratedSchema(t);
    await allowDomain(pool, {
      community: "ubc-students",
      domain: "  Student.UBC.ca ",
    });
    await allowDomain(pool, {
      community: "ubc-staff",
      domain: "ubc.ca",
      includeSubdomains: true,
    });
    // The same row again, now widened to subdomains: an update, not a second row.
    await allowDomain(pool, {
      community: "ubc-students",
      domain: "student.ubc.ca",
      includeSubdomains: true,
    });

    assert.deepEqual(await new PostgresDomainSource(pool).rows(), [
      { community: "ubc-staff", domain: "ubc.ca", includeSubdomains: true },
      {
        community: "ubc-students",
        domain: "student.ubc.ca",
        includeSubdomains: true,
      },
    ]);
  },
);

test(
  "migration_002_makes_community_optional_and_nothing_else",
  { skip: databaseSkip },
  async (t) => {
    // ADR-0030. The conformance suites prove a null community round-trips;
    // this pins that the migration dropped exactly the two `not null`s it
    // names, so a later file loosening `email` or `community` on the
    // allowlist by accident is a red test rather than a quiet change.
    const { pool, schema } = await throwawaySchema(t);
    await migrate(pool);
    const { rows } = await pool.query<{
      table_name: string;
      column_name: string;
    }>(
      "select table_name, column_name from information_schema.columns" +
        " where table_schema = $1 and is_nullable = 'YES'" +
        " and table_name in ('voter', 'voter_credential', 'pending_claim', 'allowed_domain')" +
        " order by table_name, column_name",
      [schema],
    );
    assert.deepEqual(
      rows.map((row) => `${row.table_name}.${row.column_name}`),
      [
        "pending_claim.community",
        "pending_claim.pending_password_binding",
        "pending_claim.pending_password_hash",
        "pending_claim.used_at",
        "voter.community",
        "voter.sessions_valid_from",
      ],
    );
  },
);

test(
  "a_sweep_that_deletes_a_link_before_its_queued_redeem_prevents_the_spend",
  { skip: databaseSkip },
  async (t) => {
    const pool = await migratedSchema(t);
    const store = new PostgresClaimStore(pool);
    const expiresAt = new Date(AT.getTime() + 15 * 60_000);
    const claim = {
      tokenHash: "expired-link",
      kind: "email" as const,
      subject: "ada@student.ubc.ca",
      community: null,
      proofEmailsOptIn: false,
      createdAt: AT,
      expiresAt,
    };
    assert.equal(await store.putIfBelowCap(claim, 1), true);
    const hold = await pool.connect();
    let sweep: Promise<boolean> | undefined;
    let spend: Promise<boolean> | undefined;
    try {
      await hold.query("begin");
      await hold.query(
        "select 1 from pending_claim where token_hash = 'expired-link' for update",
      );
      const holdPid = await backendPid(hold);
      // Queue the sweep first, then a redeem that read the link earlier. The
      // lock waits prove the intended ordering instead of relying on sleeps.
      sweep = store.putIfBelowCap(
        {
          ...claim,
          tokenHash: "new-link",
          subject: "sam@student.ubc.ca",
          createdAt: expiresAt,
          expiresAt: new Date(expiresAt.getTime() + 15 * 60_000),
        },
        1,
      );
      await until(async () => (await blockedBy(pool, holdPid)) >= 1);
      spend = store.markUsed("expired-link", AT);
      await until(async () => (await blockedBy(pool, holdPid)) >= 2);
      await hold.query("commit");
      assert.equal(await sweep, true);
      assert.equal(await spend, false);
      assert.equal(await store.byTokenHash("expired-link"), undefined);
      assert.equal(await store.wasUsed("expired-link"), false);
      assert.ok(await store.byTokenHash("new-link"));
    } finally {
      await hold.query("rollback").catch(() => null);
      hold.release();
      await Promise.allSettled([sweep, spend]);
    }
  },
);

test(
  "spending_a_signup_link_deletes_the_database_row_and_keeps_a_hash_only_marker",
  { skip: databaseSkip },
  async (t) => {
    const pool = await migratedSchema(t);
    const store = new PostgresClaimStore(pool);
    await store.putIfBelowCap(
      {
        tokenHash: "hash-private-address",
        kind: "email",
        subject: "private@example.test",
        pendingPassword: { hash: "password-hash", binding: "cookie-hash" },
        community: null,
        proofEmailsOptIn: true,
        createdAt: AT,
        expiresAt: new Date(AT.getTime() + 15 * 60_000),
      },
      1,
    );
    for (const column of [
      "pending_password_hash",
      "pending_password_binding",
    ]) {
      await assert.rejects(
        pool.query(`update pending_claim set ${column} = null`),
        { code: "23514", constraint: "pending_claim_password_pair" },
      );
    }
    assert.equal(await store.markUsed("hash-private-address", AT), true);
    assert.deepEqual(
      (await pool.query("select * from pending_claim")).rows,
      [],
    );
    assert.deepEqual((await pool.query("select * from used_claim")).rows, [
      { token_hash: "hash-private-address", used_at: AT },
    ]);
  },
);

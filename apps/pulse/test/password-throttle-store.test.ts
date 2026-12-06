import assert from "node:assert/strict";
import { hkdfSync } from "node:crypto";
import { describe, test, type TestContext } from "node:test";
import { parseEmail } from "../src/identity/email.js";
import {
  PostgresPasswordThrottleStore,
  PostgresVoterStore,
} from "../src/identity/pg-store.js";
import {
  InMemoryPasswordThrottleStore,
  InMemoryVoterStore,
  derivePasswordThrottleKey,
  passwordThrottleKey,
  type PasswordReservation,
} from "../src/identity/store.js";
import type { Pool } from "pg";
import { atBarrier } from "./support/barrier.js";
import { databaseSkip, migratedSchema } from "./support/database.js";

const SECRET = "session-secret-for-throttle-tests";
const ADDRESS = parseEmail("ada@example.test");
const RAW_VARIANT = " ADA@EXAMPLE.TEST ";
const VARIANT = parseEmail(RAW_VARIANT);
const OTHER = parseEmail("other@example.test");
const NOW = Date.parse("2026-11-30T12:00:00.123Z");
const MINUTE = 60_000;
const WINDOW = 15 * MINUTE;
const DAY = 24 * 60 * MINUTE;
const at = (offset = 0) => new Date(NOW + offset);
const allowed = { allowed: true };
const pausedUntil = (offset: number) => ({
  allowed: false,
  blockedUntil: at(offset),
});

async function throttleKeys(pool: Pool): Promise<string[]> {
  const { rows } = await pool.query<{ address_key: string }>(
    "select address_key from password_throttle",
  );
  return rows.map(({ address_key }) => address_key);
}

test("throttle_keys_are_hmac_digests_and_change_with_the_session_secret", () => {
  const key = passwordThrottleKey(SECRET);
  assert.match(key(ADDRESS), /^[0-9a-f]{64}$/);
  assert.equal(key(ADDRESS), key(VARIANT));
  assert.notEqual(key(ADDRESS), passwordThrottleKey("rotated-secret")(ADDRESS));
});

test("the_throttle_hmac_key_is_stable_and_separate_from_the_session_secret", () => {
  const key = derivePasswordThrottleKey(SECRET);
  assert.deepEqual(key, derivePasswordThrottleKey(SECRET));
  assert.notDeepEqual(key, Buffer.from(SECRET));
  assert.deepEqual(
    key,
    Buffer.from(
      hkdfSync("sha256", SECRET, "", "pulse/password-throttle/v1", 32),
    ),
  );
});

for (const postgres of [false, true]) {
  describe(
    `PasswordThrottleStore conformance: ${postgres ? "postgres" : "in memory"}`,
    { skip: postgres ? databaseSkip : false },
    () => {
      async function fresh(t: TestContext) {
        const pool = postgres ? await migratedSchema(t) : undefined;
        const store = pool
          ? new PostgresPasswordThrottleStore(pool, SECRET)
          : new InMemoryPasswordThrottleStore(SECRET);
        const record = async (offset = 0, address = ADDRESS) => {
          const result = await store.recordAttempt(address, at(offset));
          return result.allowed ? allowed : result;
        };
        const admit = async (count: number, offset = 0, address = ADDRESS) => {
          const reservations: PasswordReservation[] = [];
          for (let i = 0; i < count; i++) {
            const result = await store.recordAttempt(address, at(offset));
            assert.equal(result.allowed, true);
            reservations.push(result.reservation);
          }
          return reservations;
        };
        // Another instance on the same storage with the same secret, as a
        // second server process would be.
        const sibling = () =>
          pool
            ? new PostgresPasswordThrottleStore(pool, SECRET)
            : new InMemoryPasswordThrottleStore(SECRET);
        return { pool, store, record, admit, sibling };
      }

      test("address_lookup_and_throttle_share_case_and_whitespace_normalization", async (t) => {
        const { pool, record, admit } = await fresh(t);
        const voters = pool
          ? new PostgresVoterStore(pool)
          : new InMemoryVoterStore();
        const voter = await voters.create(
          {
            id: "voter",
            community: null,
            assurance: "email",
            claimedAt: at(),
            proofEmailsOptIn: false,
          },
          { kind: "email", value: ADDRESS.value, verifiedAt: at() },
        );
        assert.deepEqual(
          await voters.byCredential("email", RAW_VARIANT),
          voter,
        );
        await admit(4);
        await admit(1, WINDOW - 1, VARIANT);
        assert.deepEqual(await record(WINDOW), pausedUntil(2 * WINDOW - 1));
        assert.deepEqual(
          await record(2 * WINDOW - 2, VARIANT),
          pausedUntil(2 * WINDOW - 1),
        );
        await admit(1, 2 * WINDOW - 1);
      });

      test("an_attempt_at_the_exact_short_window_boundary_starts_a_new_window", async (t) => {
        const { record, admit } = await fresh(t);
        await admit(4);
        await admit(5, WINDOW);
        assert.deepEqual(await record(WINDOW), pausedUntil(2 * WINDOW));
      });

      test("the_twentieth_attempt_pauses_until_the_fixed_day_boundary", async (t) => {
        const { record, admit } = await fresh(t);
        for (const offset of [0, WINDOW, 2 * WINDOW, DAY - 2 * WINDOW])
          await admit(5, offset);
        assert.deepEqual(await record(DAY - 1), pausedUntil(DAY));
        await admit(5, DAY);
        assert.deepEqual(await record(DAY), pausedUntil(DAY + WINDOW));
      });

      test("a_short_pause_can_outlast_the_daily_window", async (t) => {
        const { record, admit } = await fresh(t);
        for (const offset of [0, WINDOW, 2 * WINDOW, DAY - 1])
          await admit(5, offset);
        assert.deepEqual(await record(DAY), pausedUntil(DAY + WINDOW - 1));
        await admit(1, DAY + WINDOW - 1);
      });

      test("refunds_release_all_five_slots_without_underflow", async (t) => {
        const { store, admit, record } = await fresh(t);
        const reservations = await admit(5);
        assert.deepEqual(await record(), pausedUntil(WINDOW));
        for (const reservation of reservations)
          await store.refund(VARIANT, reservation);
        await admit(5);
        assert.deepEqual(await record(), pausedUntil(WINDOW));
      });

      test("a_reservation_can_only_be_refunded_once", async (t) => {
        const { store, admit, record } = await fresh(t);
        const [reservation] = await admit(5);
        await Promise.all([
          store.refund(ADDRESS, reservation!),
          store.refund(ADDRESS, reservation!),
        ]);
        await admit(1);
        assert.deepEqual(await record(), pausedUntil(WINDOW));
      });

      test("a_reservation_refunded_on_another_store_instance_changes_nothing", async (t) => {
        const { store, admit, record, sibling } = await fresh(t);
        const [reservation] = await admit(5);
        await sibling().refund(ADDRESS, reservation!);
        assert.deepEqual(await record(), pausedUntil(WINDOW));
        // The issuing store can still refund it once.
        await store.refund(ADDRESS, reservation!);
        await admit(1);
        assert.deepEqual(await record(), pausedUntil(WINDOW));
      });

      test("a_refund_ignores_a_missing_or_replaced_row", async (t) => {
        const { pool, store, admit, record } = await fresh(t);
        const [missing, replaced] = await admit(2);
        await store.clearOnSuccess(ADDRESS, at());
        await store.refund(ADDRESS, missing!);
        if (pool) assert.deepEqual(await throttleKeys(pool), []);
        await admit(5);
        await store.refund(ADDRESS, replaced!);
        assert.deepEqual(await record(), pausedUntil(WINDOW));
      });

      test("a_refund_from_an_older_window_preserves_the_current_short_pause", async (t) => {
        const { store, admit, record } = await fresh(t);
        const [reservation] = await admit(5);
        for (const offset of [WINDOW, 2 * WINDOW, 3 * WINDOW])
          await admit(5, offset);
        assert.deepEqual(await record(3 * WINDOW), pausedUntil(DAY));
        await store.refund(ADDRESS, reservation!);
        assert.deepEqual(await record(3 * WINDOW), pausedUntil(4 * WINDOW));
      });

      test("success_clears_the_row_and_attempts_remove_stale_keys", async (t) => {
        const { pool, store, record, admit } = await fresh(t);
        await admit(5);
        await admit(5, 0, OTHER);
        await store.clearOnSuccess(VARIANT, at());
        if (pool)
          assert.deepEqual(await throttleKeys(pool), [
            passwordThrottleKey(SECRET)(OTHER),
          ]);
        await admit(1);
        await admit(1, DAY + 1);
        if (pool)
          assert.deepEqual(await throttleKeys(pool), [
            passwordThrottleKey(SECRET)(ADDRESS),
          ]);
        // Rewind the fake clock: a stale row merely ignored on read would still block here.
        assert.deepEqual(await record(1, OTHER), allowed);
      });
    },
  );
}

test(
  "overlapping_postgres_attempts_reserve_only_the_remaining_slots",
  { skip: databaseSkip },
  async (t) => {
    const pool = await migratedSchema(t);
    const store = new PostgresPasswordThrottleStore(pool, SECRET);
    await store.recordAttempt(ADDRESS, at());
    const key = passwordThrottleKey(SECRET)(ADDRESS);
    const results = await atBarrier(
      pool,
      "select 1 from password_throttle where address_key = $1 for update",
      [key],
      6,
      () =>
        Promise.all(
          Array.from({ length: 6 }, () => store.recordAttempt(ADDRESS, at())),
        ),
      /insert into password_throttle/,
    );
    assert.equal(results.filter((result) => result.allowed).length, 4);
    assert.deepEqual(
      results.filter((result) => !result.allowed),
      [
        { allowed: false, blockedUntil: at(WINDOW) },
        { allowed: false, blockedUntil: at(WINDOW) },
      ],
    );
    assert.deepEqual(
      (await pool.query("select attempts, day_attempts from password_throttle"))
        .rows,
      [{ attempts: 5, day_attempts: 5 }],
    );
  },
);

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseEmail } from "../src/identity/email.js";
import {
  COMMON_PASSWORDS_COUNT,
  COMMON_PASSWORDS_SHA256,
  DUMMY_HASH,
  HashGate,
  HashGateFullError,
  KEY_BYTES,
  MAX_CONCURRENT_HASHES,
  MAX_QUEUED_HASHES,
  PASSWORD_RULE_MESSAGES,
  SALT_BYTES,
  SCRYPT_PARAMS,
  UnsupportedPasswordHashError,
  checkPassword,
  createPasswordHasher,
  isCommonPassword,
  loadCommonPasswords,
  type ScryptParams,
} from "../src/identity/password.js";

/** Cheap enough for many tests; the real cost is pinned separately. */
const FAST: ScryptParams = { ln: 10, r: 8, p: 1 };
const fast = () => createPasswordHasher({ params: FAST });

// --- rules ----------------------------------------------------------------

test("password_shorter_than_eight_characters_is_refused_with_the_rule_message", () => {
  const result = checkPassword("seven77");
  assert.deepEqual(result, {
    ok: false,
    rule: "too_short",
    message: "Use at least 8 characters.",
  });
});

test("length_is_counted_in_code_points_after_nfkc", () => {
  // Eight emoji are sixteen UTF-16 units but eight characters: allowed.
  assert.equal(checkPassword("🦊🐙🦉🐝🦋🐢🦀🐳").ok, true);
  // Seven emoji are fourteen units but seven characters: refused.
  assert.equal(checkPassword("🦊🐙🦉🐝🦋🐢🦀").ok, false);
  // "ﬁ" (one code point) becomes "fi" (two) under NFKC: seven typed, ten counted.
  assert.equal(checkPassword("qﬁqﬁqﬁx").ok, true);
});

test("password_longer_than_256_characters_is_refused", () => {
  assert.equal(checkPassword("x".repeat(255) + "q").ok, true);
  const result = checkPassword("x".repeat(256) + "q");
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.rule, "too_long");
});

test("password_is_never_trimmed_and_spaces_are_allowed", () => {
  const result = checkPassword("  quiet harbour lamp  ");
  assert.deepEqual(result, { ok: true, password: "  quiet harbour lamp  " });
  // Spaces count toward the length.
  assert.equal(checkPassword("   abc  ").ok, true);
});

test("no_composition_rules_apply", () => {
  assert.equal(checkPassword("plumtreeharbourlamp").ok, true);
});

test("common_password_is_refused_case_insensitively", () => {
  for (const common of ["password", "PassWord", "12345678", "QWERTYUIOP"]) {
    const result = checkPassword(common);
    assert.equal(result.ok, false, common);
    assert.equal(
      !result.ok && result.message,
      PASSWORD_RULE_MESSAGES.too_common,
    );
  }
});

test("common_password_matches_through_nfkc", () => {
  // Full-width digits fold to ASCII under NFKC.
  assert.equal(isCommonPassword("１２３４５６７８"), true);
  assert.equal(checkPassword("１２３４５６７８").ok, false);
});

test("own_address_or_local_part_is_refused", () => {
  const address = parseEmail("Harbour.Lamp@example.org");
  for (const attempt of ["harbour.lamp@example.org", "HARBOUR.LAMP"]) {
    const result = checkPassword(attempt, { address });
    assert.deepEqual(result, {
      ok: false,
      rule: "is_address",
      message: "Do not use your email address as your password.",
    });
  }
  // Without the address the same string is fine.
  assert.equal(checkPassword("harbour.lamp").ok, true);
});

test("accepted_password_comes_back_in_nfkc_form", () => {
  const composed = "café au lait";
  const decomposed = "café au lait";
  const a = checkPassword(composed);
  const b = checkPassword(decomposed);
  assert.equal(a.ok && b.ok && a.password === b.password, true);
});

// --- the list -------------------------------------------------------------

test("bundled_list_matches_its_reviewed_checksum_and_size", () => {
  const bytes = readFileSync(
    new URL("../src/identity/data/common-passwords.txt", import.meta.url),
  );
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    COMMON_PASSWORDS_SHA256,
  );
  assert.equal(COMMON_PASSWORDS_COUNT, 100_000);
  // Case-folding merges some lines, so the set is a little smaller.
  const size = loadCommonPasswords().size;
  assert.ok(size > 90_000 && size <= COMMON_PASSWORDS_COUNT, String(size));
});

// --- hashing --------------------------------------------------------------

test("current_cost_is_the_adr_0052_setting", () => {
  assert.deepEqual(SCRYPT_PARAMS, { ln: 15, r: 8, p: 3 });
  assert.equal(SALT_BYTES, 16);
  assert.equal(KEY_BYTES, 32);
});

test("hash_is_a_phc_string_carrying_its_parameters", async () => {
  const encoded = await fast().hash("quiet harbour lamp");
  const match =
    /^\$scrypt\$ln=10,r=8,p=1\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(
      encoded,
    );
  assert.ok(match, encoded);
  assert.equal(Buffer.from(match[1] as string, "base64").length, 16);
  assert.equal(Buffer.from(match[2] as string, "base64").length, 32);
});

test("hash_never_contains_the_password", async () => {
  const encoded = await fast().hash("quiet harbour lamp");
  assert.equal(encoded.includes("quiet"), false);
});

test("same_password_hashes_differently_each_time", async () => {
  const hasher = fast();
  assert.notEqual(
    await hasher.hash("quiet harbour lamp"),
    await hasher.hash("quiet harbour lamp"),
  );
});

test("right_password_verifies_and_wrong_password_does_not", async () => {
  const hasher = fast();
  const encoded = await hasher.hash("quiet harbour lamp");
  assert.equal(await hasher.verify("quiet harbour lamp", encoded), true);
  assert.equal(await hasher.verify("quiet harbour lamb", encoded), false);
  assert.equal(await hasher.verify("Quiet harbour lamp", encoded), false);
  assert.equal(await hasher.verify("quiet harbour lamp ", encoded), false);
});

test("nfkc_equivalent_inputs_verify_against_one_hash", async () => {
  const hasher = fast();
  const encoded = await hasher.hash("café １２３");
  assert.equal(await hasher.verify("café 123", encoded), true);
  assert.equal(await hasher.verify("café 123", encoded), true);
});

test("no_stored_hash_verifies_false_against_the_dummy", async () => {
  const hasher = fast();
  assert.equal(await hasher.verify("quiet harbour lamp", null), false);
  assert.equal(await hasher.verify("", null), false);
});

test("dummy_hash_carries_the_current_parameters", () => {
  const hasher = createPasswordHasher();
  assert.equal(hasher.needsRehash(DUMMY_HASH), false);
  assert.ok(DUMMY_HASH.startsWith("$scrypt$ln=15,r=8,p=3$"));
});

test("hash_from_older_parameters_still_verifies_and_needs_rehash", async () => {
  const old = createPasswordHasher({ params: { ln: 10, r: 8, p: 1 } });
  const current = createPasswordHasher({ params: { ln: 11, r: 8, p: 1 } });
  const encoded = await old.hash("quiet harbour lamp");
  assert.equal(await current.verify("quiet harbour lamp", encoded), true);
  assert.equal(current.needsRehash(encoded), true);
  assert.equal(old.needsRehash(encoded), false);
  const fresh = await current.hash("quiet harbour lamp");
  assert.equal(current.needsRehash(fresh), false);
});

test("any_parameter_change_needs_rehash", async () => {
  const encoded = await fast().hash("quiet harbour lamp");
  for (const params of [
    { ln: 10, r: 4, p: 1 },
    { ln: 10, r: 8, p: 2 },
    { ln: 9, r: 8, p: 1 },
  ]) {
    assert.equal(
      createPasswordHasher({ params }).needsRehash(encoded),
      true,
      JSON.stringify(params),
    );
  }
});

test("another_algorithm_needs_rehash_and_cannot_be_verified", async () => {
  const argon =
    "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaA";
  const hasher = fast();
  assert.equal(hasher.needsRehash(argon), true);
  await assert.rejects(hasher.verify("x", argon), UnsupportedPasswordHashError);
});

test("malformed_stored_hash_is_refused_without_quoting_it", async () => {
  const hasher = fast();
  const good = await hasher.hash("quiet harbour lamp");
  for (const bad of [
    "",
    good.replace("ln=10", "ln=0"),
    good + "=",
    good.slice(0, -1) + "!",
    good.replace(/\$[^$]+$/, "$AAAA"),
  ]) {
    const error = await hasher.verify("quiet harbour lamp", bad).then(
      () => undefined,
      (e: unknown) => e,
    );
    assert.ok(error instanceof UnsupportedPasswordHashError, bad);
    assert.equal(error.message.includes("scrypt$"), false);
  }
});

// --- the gate -------------------------------------------------------------

function deferred() {
  let release!: () => void;
  const done = new Promise<void>((resolve) => (release = resolve));
  return { done, release };
}

test("gate_defaults_are_two_running_and_sixteen_queued", () => {
  const gate = new HashGate();
  assert.equal(MAX_CONCURRENT_HASHES, 2);
  assert.equal(MAX_QUEUED_HASHES, 16);
  assert.equal(gate.maxConcurrent, 2);
  assert.equal(gate.maxQueued, 16);
});

test("gate_runs_two_queues_sixteen_and_refuses_the_next_without_running_it", async () => {
  const gate = new HashGate();
  const hold = deferred();
  let started = 0;
  const work = async () => {
    started += 1;
    await hold.done;
  };
  const accepted = Array.from({ length: 18 }, () => gate.run(work));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(gate.active, 2);
  assert.equal(gate.queued, 16);
  assert.equal(started, 2);

  let ranRefused = false;
  await assert.rejects(
    gate.run(async () => {
      ranRefused = true;
    }),
    HashGateFullError,
  );
  assert.equal(ranRefused, false);

  hold.release();
  await Promise.all(accepted);
  assert.equal(started, 18);
  assert.equal(gate.active, 0);
  assert.equal(gate.queued, 0);
});

test("gate_never_runs_more_than_its_limit_at_once", async () => {
  const gate = new HashGate({ maxConcurrent: 2, maxQueued: 10 });
  let running = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 12 }, () =>
      gate.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 2));
        running -= 1;
      }),
    ),
  );
  assert.equal(peak, 2);
});

test("gate_frees_its_slot_when_the_work_fails", async () => {
  const gate = new HashGate({ maxConcurrent: 1, maxQueued: 0 });
  await assert.rejects(
    gate.run(async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.equal(gate.active, 0);
  assert.equal(await gate.run(async () => "ok"), "ok");
});

test("hasher_refuses_when_its_gate_is_full_without_hashing", async () => {
  const gate = new HashGate({ maxConcurrent: 1, maxQueued: 0 });
  const hold = deferred();
  const blocker = gate.run(() => hold.done);
  const hasher = createPasswordHasher({ gate, params: FAST });
  await assert.rejects(hasher.hash("quiet harbour lamp"), HashGateFullError);
  await assert.rejects(
    hasher.verify("quiet harbour lamp", null),
    HashGateFullError,
  );
  assert.equal(gate.active, 1);
  hold.release();
  await blocker;
});

test("hasher_work_goes_through_the_gate", async () => {
  const gate = new HashGate({ maxConcurrent: 1, maxQueued: 4 });
  const hasher = createPasswordHasher({ gate, params: FAST });
  const pending = [hasher.hash("quiet harbour lamp"), hasher.verify("x", null)];
  assert.equal(gate.active, 1);
  assert.equal(gate.queued, 1);
  await Promise.all(pending);
});

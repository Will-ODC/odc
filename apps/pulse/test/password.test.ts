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
  MAX_PASSWORD_INPUT_BYTES,
  MAX_QUEUED_HASHES,
  MIN_CONTEXT_LOCAL_PART,
  PASSWORD_RULE_MESSAGES,
  SALT_BYTES,
  SCRYPT_CEILING,
  SCRYPT_FLOOR,
  SCRYPT_MAXMEM,
  SCRYPT_PARAMS,
  SITE_WORDS,
  UnsupportedPasswordHashError,
  UnusablePasswordInputError,
  checkPassword,
  createPasswordHasher,
  encodeHash,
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

test("input_over_1024_bytes_is_too_long_before_nfkc", () => {
  // 256 four-byte code points: 1,024 bytes, allowed.
  assert.equal(checkPassword("🦊".repeat(256)).ok, true);
  // A few code points that NFKC would expand, but over the byte limit typed.
  const result = checkPassword("ﷺ".repeat(400));
  assert.equal(!result.ok && result.rule, "too_long");
});

test("lone_surrogate_or_control_character_is_refused", () => {
  for (const bad of [
    "abcdefg\ud800",
    "abcd\udc00efgh",
    "abc\tdefgh",
    "abcdefgh\n",
    "abc\u0000defgh",
    "abc\u007fdefgh",
  ]) {
    assert.deepEqual(
      checkPassword(bad),
      {
        ok: false,
        rule: "invalid_character",
        message: "Use letters, numbers, symbols or spaces only.",
      },
      JSON.stringify(bad),
    );
  }
  // A well-formed surrogate pair is one ordinary character.
  assert.equal(checkPassword("abcdefg🦊").ok, true);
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
      message:
        "Do not include your email address, or the part before the @, in your password.",
    });
  }
  // Without the address the same string is fine.
  assert.equal(checkPassword("harbour.lamp").ok, true);
});

test("password_containing_the_local_part_is_refused", () => {
  const address = parseEmail("Harbour@example.org");
  for (const attempt of [
    "harbour123",
    "myHARBOURlamp",
    "ｈａｒｂｏｕｒ-lamp-99",
    "x harbour@example.org y",
  ]) {
    const result = checkPassword(attempt, { address });
    assert.equal(!result.ok && result.rule, "is_address", attempt);
  }
});

test("local_part_shorter_than_four_characters_is_not_looked_for", () => {
  assert.equal(MIN_CONTEXT_LOCAL_PART, 4);
  const address = parseEmail("kim@example.org");
  assert.equal(checkPassword("kimberley lamp", { address }).ok, true);
  // The whole address is still refused inside a password.
  const whole = checkPassword("my kim@example.org!", { address });
  assert.equal(!whole.ok && whole.rule, "is_address");
  // Four characters is enough.
  const four = checkPassword("savannah lamps", {
    address: parseEmail("anna@example.org"),
  });
  // Inside a longer word too; the message says what was looked for.
  assert.deepEqual(four, {
    ok: false,
    rule: "is_address",
    message: PASSWORD_RULE_MESSAGES.is_address,
  });
});

test("password_containing_a_site_name_is_refused_naming_that_rule", () => {
  assert.deepEqual(SITE_WORDS, [
    "pulse",
    "onlinedemocracy",
    "online democracy",
  ]);
  for (const attempt of [
    "mypulse2026",
    "PULSEharbour",
    "harbour Pulse lamp",
    "OnlineDemocracy!",
    "ｐｕｌｓｅharbour",
    "pulſeharbour",
    "go onlinedemocracy go",
    "Online Democracy rocks",
    "online\u00A0democracy 2026", // no-break space folds to a space
    "impulse buying habit",
  ]) {
    const result = checkPassword(attempt);
    assert.deepEqual(
      result,
      {
        ok: false,
        rule: "has_site_name",
        message:
          "Do not include the site's name (Pulse or Online Democracy) in your password.",
      },
      attempt,
    );
  }
  assert.equal(checkPassword("pul se harbour").ok, true);
});

test("invisible_characters_do_not_hide_a_context_word", () => {
  for (const attempt of [
    "pul\u200Bse harbour", // zero-width space
    "pul\u00ADse harbour", // soft hyphen
    "online\u200Ddemocracy", // zero-width joiner
    "pulse\uFEFF harbour", // zero-width no-break space
  ]) {
    const result = checkPassword(attempt);
    assert.equal(!result.ok && result.rule, "has_site_name", attempt);
  }
  const address = parseEmail("harbour@example.org");
  const hidden = checkPassword("har\u00ADbour lamp", { address });
  assert.equal(!hidden.ok && hidden.rule, "is_address");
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

test("hash_at_another_allowed_cost_still_verifies_and_needs_rehash", async () => {
  const dearer = createPasswordHasher({ params: { ln: 11, r: 8, p: 2 } });
  const current = fast();
  const encoded = await dearer.hash("quiet harbour lamp");
  assert.equal(current.supports(encoded), true);
  assert.equal(await current.verify("quiet harbour lamp", encoded), true);
  assert.equal(current.needsRehash(encoded), true);
  assert.equal(dearer.needsRehash(encoded), false);
  const fresh = await current.hash("quiet harbour lamp");
  assert.equal(current.needsRehash(fresh), false);
});

test("hash_at_the_ceiling_cost_verifies_under_the_real_cost", async () => {
  // ln=16, r=8 needs exactly 64 MiB, so SCRYPT_MAXMEM must sit above it.
  assert.deepEqual(SCRYPT_CEILING, { ln: 16, r: 8, p: 3 });
  assert.ok(SCRYPT_MAXMEM > 128 * 2 ** 16 * 8);
  const ceiling = createPasswordHasher({ params: SCRYPT_CEILING });
  const encoded = await ceiling.hash("quiet harbour lamp");
  const current = createPasswordHasher();
  assert.equal(current.supports(encoded), true);
  assert.equal(await current.verify("quiet harbour lamp", encoded), true);
  assert.equal(current.needsRehash(encoded), true);
});

test("costs_are_ordered_floor_then_current_then_ceiling", () => {
  // Holds after any raise; the module also refuses to load without it.
  for (const key of ["ln", "r", "p"] as const) {
    assert.ok(SCRYPT_FLOOR[key] <= SCRYPT_PARAMS[key], key);
    assert.ok(SCRYPT_PARAMS[key] <= SCRYPT_CEILING[key], key);
  }
  // The production hasher's floor is SCRYPT_FLOOR exactly: a hash at it
  // verifies, and one a step below it in any of ln, r or p does not.
  const hasher = createPasswordHasher();
  const at = encodeHash(SCRYPT_FLOOR, Buffer.alloc(16, 7), Buffer.alloc(32, 9));
  assert.equal(hasher.supports(at), true);
  for (const key of ["ln", "r", "p"] as const) {
    const below = { ...SCRYPT_FLOOR, [key]: SCRYPT_FLOOR[key] - 1 };
    assert.equal(
      hasher.supports(
        encodeHash(below, Buffer.alloc(16, 7), Buffer.alloc(32, 9)),
      ),
      false,
      key,
    );
  }
});

test("a_floor_above_the_current_cost_is_refused", () => {
  assert.throws(
    () => createPasswordHasher({ params: FAST, floor: SCRYPT_FLOOR }),
    RangeError,
  );
});

test("raising_the_cost_keeps_hashes_at_the_floor_verifying_and_due_a_rehash", async () => {
  // Security audit 2026-11-30, S1: a later PR raising the current cost must
  // not lock out everyone whose hash was made at the old one.
  const atFloor = await fast().hash("quiet harbour lamp");
  const raised = createPasswordHasher({
    params: { ln: 11, r: 8, p: 2 },
    floor: FAST,
  });
  assert.equal(raised.supports(atFloor), true);
  assert.equal(await raised.verify("quiet harbour lamp", atFloor), true);
  assert.equal(await raised.verify("wrong harbour lamp", atFloor), false);
  assert.equal(raised.needsRehash(atFloor), true);
});

test("raising_the_real_cost_keeps_todays_hashes_verifying", async () => {
  // As production would run after SCRYPT_PARAMS rises to ln=16 and the floor
  // stays put.
  // Made at the floor itself, so the test still means "an old hash" after
  // SCRYPT_PARAMS rises.
  const today = await createPasswordHasher({ params: SCRYPT_FLOOR }).hash(
    "quiet harbour lamp",
  );
  const raised = createPasswordHasher({ params: SCRYPT_CEILING });
  assert.equal(raised.supports(today), true);
  assert.equal(await raised.verify("quiet harbour lamp", today), true);
  assert.equal(raised.needsRehash(today), true);
});

test("hash_below_the_floor_is_refused_with_equal_work_after_a_raise", async () => {
  const gate = new HashGate({ maxConcurrent: 1, maxQueued: 0 });
  const raised = createPasswordHasher({
    gate,
    params: { ln: 11, r: 8, p: 2 },
    floor: { ln: 10, r: 8, p: 2 },
  });
  // ln=10, p=1 is below this floor's p.
  const below = await fast().hash("quiet harbour lamp");
  assert.equal(raised.supports(below), false);
  const pending = raised.verify("quiet harbour lamp", below);
  // It still costs a hash through the gate: the dummy at the current cost.
  assert.equal(gate.active, 1);
  assert.equal(await pending, false);
  assert.equal(raised.needsRehash(below), true);
});

/** A stored string at this cost, with a well-formed salt and key. */
function storedAt(ln: number, r: number, p: number): string {
  return encodeHash({ ln, r, p }, Buffer.alloc(16, 7), Buffer.alloc(32, 9));
}

test("stored_cost_below_the_current_one_is_never_verified", async () => {
  const hasher = createPasswordHasher();
  // A cheap hash of the right password must not let a guess through fast.
  const cheap = await createPasswordHasher({
    params: { ln: 10, r: 8, p: 3 },
  }).hash("quiet harbour lamp");
  for (const stored of [
    cheap,
    storedAt(1, 1, 1),
    storedAt(15, 4, 3),
    storedAt(15, 8, 2),
  ]) {
    assert.equal(hasher.supports(stored), false, stored);
    assert.equal(hasher.needsRehash(stored), true);
  }
  assert.equal(await hasher.verify("quiet harbour lamp", cheap), false);
});

test("stored_cost_above_the_ceiling_is_never_verified_and_never_throws", async () => {
  const hasher = createPasswordHasher();
  for (const stored of [
    storedAt(15, 8, 999),
    storedAt(17, 8, 3),
    storedAt(40, 8, 3),
    storedAt(16, 9, 3),
  ]) {
    assert.equal(hasher.supports(stored), false, stored);
  }
  // Each costs one ordinary hash against the dummy, not 54 s or a RangeError.
  const start = performance.now();
  assert.equal(await hasher.verify("x", storedAt(15, 8, 999)), false);
  assert.equal(await hasher.verify("x", storedAt(40, 8, 3)), false);
  assert.ok(performance.now() - start < 5_000);
});

test("unreadable_stored_hash_costs_one_dummy_hash_through_the_gate", async () => {
  const gate = new HashGate({ maxConcurrent: 1, maxQueued: 0 });
  const hasher = createPasswordHasher({ gate, params: FAST });
  const pending = hasher.verify("x", storedAt(1, 1, 1));
  assert.equal(gate.active, 1);
  assert.equal(await pending, false);
});

test("scrypt_refusing_a_cost_is_mapped_to_this_modules_error", async () => {
  // 128·N·r at ln=20 is 1 GiB, over SCRYPT_MAXMEM.
  const hasher = createPasswordHasher({ params: { ln: 20, r: 8, p: 1 } });
  await assert.rejects(hasher.hash("quiet harbour lamp"), (error: unknown) => {
    assert.ok(error instanceof UnsupportedPasswordHashError);
    return true;
  });
  // The dummy is made with the same cost; a failed one is not cached, so
  // each attempt fails the same way rather than replaying a stale rejection.
  for (let i = 0; i < 2; i += 1) {
    await assert.rejects(
      hasher.verify("x", null),
      UnsupportedPasswordHashError,
    );
  }
});

// --- input bounds ---------------------------------------------------------

test("hash_refuses_input_over_1024_bytes_or_with_a_lone_surrogate", async () => {
  const gate = new HashGate();
  const hasher = createPasswordHasher({ gate, params: FAST });
  assert.equal(MAX_PASSWORD_INPUT_BYTES, 1024);
  for (const input of [
    "a".repeat(1025),
    // 342 three-byte characters: 342 UTF-16 units but 1,026 bytes.
    "€".repeat(342),
    "abcdefg\ud800",
  ]) {
    await assert.rejects(hasher.hash(input), UnusablePasswordInputError);
  }
  assert.equal(gate.active, 0);
  // 1,024 bytes exactly is taken.
  assert.ok(await hasher.hash("a".repeat(1024)));
});

test("verify_of_an_unusable_input_runs_the_dummy_and_answers_false", async () => {
  const gate = new HashGate({ maxConcurrent: 1, maxQueued: 0 });
  const hasher = createPasswordHasher({ gate, params: FAST });
  const stored = await hasher.hash("a".repeat(1024));
  const pending = hasher.verify("a".repeat(1025), stored);
  assert.equal(gate.active, 1);
  assert.equal(await pending, false);
});

test("lone_surrogate_does_not_match_a_hash_of_the_replacement_character", async () => {
  const hasher = fast();
  const stored = await hasher.hash("abcdefg�");
  assert.equal(await hasher.verify("abcdefg�", stored), true);
  assert.equal(await hasher.verify("abcdefg\ud800", stored), false);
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

test("another_algorithm_needs_rehash_and_is_never_verified", async () => {
  const argon =
    "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaA";
  const hasher = fast();
  assert.equal(hasher.needsRehash(argon), true);
  assert.equal(hasher.supports(argon), false);
  assert.equal(await hasher.verify("x", argon), false);
});

test("malformed_stored_hash_is_never_verified", async () => {
  const hasher = fast();
  const good = await hasher.hash("quiet harbour lamp");
  for (const bad of [
    "",
    good.replace("ln=10", "ln=0"),
    good + "=",
    good.slice(0, -1) + "!",
    good.replace(/\$[^$]+$/, "$AAAA"),
  ]) {
    assert.equal(hasher.supports(bad), false, bad);
    assert.equal(await hasher.verify("quiet harbour lamp", bad), false, bad);
  }
  assert.equal(hasher.supports(good), true);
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

test("gate_needs_at_least_one_slot_and_a_whole_queue", () => {
  for (const options of [
    { maxConcurrent: 0 },
    { maxConcurrent: -1 },
    { maxConcurrent: 1.5 },
    { maxConcurrent: Number.NaN },
    { maxQueued: -1 },
    { maxQueued: 0.5 },
  ]) {
    assert.throws(() => new HashGate(options), RangeError);
  }
  assert.equal(new HashGate({ maxConcurrent: 1, maxQueued: 0 }).maxQueued, 0);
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

test("a released hash slot rejects hashing and verification even while a new slot is active", async () => {
  const gate = new HashGate({ maxConcurrent: 1, maxQueued: 0 });
  const hasher = createPasswordHasher({ gate, params: FAST });
  const released = await hasher.withSlot(async (slot) => slot);
  const password = "quiet harbour lamp";
  assert.equal(gate.active, 0);
  await assert.rejects(released.hash(password), /hash slot has been released/i);
  await assert.rejects(
    released.verify(password, null),
    /hash slot has been released/i,
  );

  await hasher.withSlot(async (slot) => {
    const hash = await slot.hash(password);
    await assert.rejects(
      released.verify(password, hash),
      /hash slot has been released/i,
    );
    assert.equal(await slot.verify(password, hash), true);
  });
});

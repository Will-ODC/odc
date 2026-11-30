import assert from "node:assert/strict";
import { test } from "node:test";
import { createPasswordHasher } from "../src/identity/password.js";

/**
 * ADR-0052 decision 3, equal work: a refusal for an address with no account
 * (the dummy hash) costs the same as a wrong password (the real hash), at the
 * real cost. A loose bound: it catches a path that skips the hash (orders of
 * magnitude faster), not scheduler noise.
 */
test("dummy_hash_verify_takes_about_as_long_as_a_real_wrong_password", async () => {
  const hasher = createPasswordHasher();
  const stored = await hasher.hash("quiet harbour lamp");

  const time = async (run: () => Promise<boolean>) => {
    const start = performance.now();
    assert.equal(await run(), false);
    return performance.now() - start;
  };
  const real: number[] = [];
  const dummy: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    real.push(await time(() => hasher.verify("wrong password", stored)));
    dummy.push(await time(() => hasher.verify("wrong password", null)));
  }
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[1] as number;
  const ratio = median(dummy) / median(real);
  assert.ok(
    ratio > 0.5 && ratio < 2,
    `dummy ${median(dummy).toFixed(0)} ms vs real ${median(real).toFixed(0)} ms`,
  );
});

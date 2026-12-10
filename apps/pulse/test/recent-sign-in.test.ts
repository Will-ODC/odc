import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isRecentSignIn,
  RECENT_SIGN_IN_MS,
} from "../src/http/recent-sign-in.js";

const ISSUED = new Date("2026-12-09T12:00:00.000Z");
const at = (ms: number) => new Date(ISSUED.getTime() + ms);

test("recent_means_issued_less_than_ten_minutes_ago", () => {
  assert.equal(RECENT_SIGN_IN_MS, 10 * 60 * 1000);
  assert.equal(isRecentSignIn(ISSUED, at(0)), true);
  assert.equal(isRecentSignIn(ISSUED, at(RECENT_SIGN_IN_MS - 1)), true);
  assert.equal(isRecentSignIn(ISSUED, at(RECENT_SIGN_IN_MS)), false);
  assert.equal(isRecentSignIn(ISSUED, at(30 * 24 * 60 * 60 * 1000)), false);
});

test("an_issue_time_ahead_of_this_clock_counts_as_recent", () => {
  // Another instance's clock ran fast; the cookie's MAC proves it is ours.
  assert.equal(isRecentSignIn(ISSUED, at(-5_000)), true);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ASSURANCE_LEVELS,
  CREDENTIAL_KINDS,
  assuranceOf,
  assuranceOfAll,
  compareAssurance,
  meetsAssurance,
  parseAssurance,
  parseCredentialKind,
} from "../src/identity/assurance.js";

test("the_levels_run_none_then_link_then_email_then_provider", () => {
  // Decided 2026-09-12 (P8 decision 1), with `provider` placed above `email`
  // by the operator on 2026-11-29 (ADR-0051, D8). The order lives here and
  // nowhere else — the database stores only the words.
  assert.deepEqual(ASSURANCE_LEVELS, ["none", "link", "email", "provider"]);
  assert.ok(compareAssurance("none", "link") < 0);
  assert.ok(compareAssurance("link", "email") < 0);
  assert.ok(compareAssurance("email", "provider") < 0);
  assert.equal(compareAssurance("email", "email"), 0);
  assert.ok(compareAssurance("email", "none") > 0);
  assert.ok(compareAssurance("provider", "email") > 0);
});

test("a_level_meets_itself_and_everything_below_it_only", () => {
  assert.equal(meetsAssurance("email", "link"), true);
  assert.equal(meetsAssurance("link", "link"), true);
  assert.equal(meetsAssurance("link", "email"), false);
  assert.equal(meetsAssurance("none", "link"), false);
  assert.equal(meetsAssurance("provider", "email"), true);
  assert.equal(meetsAssurance("email", "provider"), false);
});

test("a_stored_word_is_read_back_only_if_this_build_knows_it", () => {
  assert.equal(parseAssurance("link"), "link");
  assert.equal(parseAssurance("provider"), "provider");
  // Neither demoted to `none` nor promoted: refused.
  assert.throws(() => parseAssurance("in_person"), /unknown assurance level/);
  assert.throws(() => parseAssurance("Email"), /unknown assurance level/);
  assert.throws(() => parseAssurance("google"), /unknown assurance level/);
});

test("a_stored_credential_kind_is_read_back_only_if_this_build_knows_it", () => {
  assert.deepEqual(CREDENTIAL_KINDS, ["email", "google", "facebook"]);
  for (const kind of CREDENTIAL_KINDS)
    assert.equal(parseCredentialKind(kind), kind);
  // A level is not a kind, and case matters.
  for (const word of ["provider", "none", "link", "Google", "apple", ""])
    assert.throws(() => parseCredentialKind(word), /unknown credential kind/);
});

test("each_kind_confers_its_level", () => {
  // ADR-0051 decision 4 amends ADR-0033 decision 3: a table, not identity.
  assert.equal(assuranceOf("email"), "email");
  assert.equal(assuranceOf("google"), "provider");
  assert.equal(assuranceOf("facebook"), "provider");
});

test("a_voter_is_at_the_highest_level_any_credential_confers", () => {
  assert.equal(assuranceOfAll([]), "none");
  assert.equal(assuranceOfAll(["email"]), "email");
  assert.equal(assuranceOfAll(["email", "google"]), "provider");
  assert.equal(assuranceOfAll(["facebook", "email"]), "provider");
  assert.equal(assuranceOfAll(["email", "email"]), "email");
});

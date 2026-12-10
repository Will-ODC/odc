import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { test, type TestContext } from "node:test";
import { RECENT_SIGN_IN_MS } from "../src/http/recent-sign-in.js";
import { createServer } from "../src/http/server.js";
import { cookieNames, SessionSigner } from "../src/http/session.js";
import {
  DomainAllowlist,
  StaticDomainSource,
} from "../src/identity/allowlist.js";
import { ClaimService } from "../src/identity/claim.js";
import { claimMailText, ConsoleMailer } from "../src/identity/mailer.js";
import { createPasswordHasher, HashGate } from "../src/identity/password.js";
import {
  InMemoryClaimStore,
  InMemoryPasswordThrottleStore,
  InMemoryVoterStore,
  type Credential,
} from "../src/identity/store.js";
import { SERVED_LOGGER } from "../src/main.js";
import { ConfirmationKey } from "../src/voting/confirmation.js";
import { InMemorySuggestionStore } from "../src/voting/suggestions.js";
import { InMemoryVotingStore } from "../src/voting/store.js";
import { sendOriginLikeABrowser } from "./support/origin.js";

// ADR-0052 step 4d: setting, changing and removing a password while signed
// in, `hasPassword` and `owner` on /api/me, and the "reset" fallback link.

const ORIGIN = "https://pulse.test";
const EMAIL = "ada@example.test";
const SECOND = "second-address@example.test";
const OWNER = "owner@example.test";
const PASSWORD = "Midnight train at 7";
const OTHER_PASSWORD = "Another long sentence 42";
const SECRET = "test-secret-that-is-long-enough-x";
const SET = "/api/me/password";
const REMOVE = "/api/me/password/remove";
const names = cookieNames(true);
const COST = { ln: 4, r: 1, p: 1 };

const notice = (change: "set" | "changed") =>
  `A password was ${change} on your Pulse account. If this was not you, sign in with an emailed link from the sign-in page and remove it.`;
const REMOVED_NOTICE =
  "A password was removed from your Pulse account. If this was not you, sign in with an emailed link from the sign-in page, then sign out, which signs you out on every device.";

async function setup(
  t: TestContext,
  {
    enabled = true,
    ownerEmail,
  }: { enabled?: boolean; ownerEmail?: string } = {},
) {
  let now = new Date("2026-12-09T12:00:00Z");
  const clock = () => now;
  const advance = (ms: number) => {
    now = new Date(now.getTime() + ms);
  };
  const gate = new HashGate({ maxConcurrent: 1, maxQueued: 0 });
  const hasher = createPasswordHasher({ gate, params: COST });
  let duringHash: (() => Promise<void>) | undefined;
  const hash = t.mock.fn(async (password: string) => {
    const [hashed] = await Promise.all([hasher.hash(password), duringHash?.()]);
    return hashed;
  });
  const voters = new InMemoryVoterStore();
  const signer = new SessionSigner(SECRET, { clock });
  const mailer = new ConsoleMailer(() => {});
  const faults: unknown[] = [];
  const claims = new ClaimService(
    {
      membership: new DomainAllowlist(new StaticDomainSource([])),
      voters,
      claims: new InMemoryClaimStore(voters),
      mailer,
      linkFor: (token) => `${ORIGIN}/sign-in?token=${token}`,
    },
    { clock, log: (message, fault) => faults.push([message, fault]) },
  );
  const logs: string[] = [];
  const app = sendOriginLikeABrowser(
    await createServer({
      claims,
      voters,
      votes: new InMemoryVotingStore(clock),
      signer,
      clock,
      webOrigin: ORIGIN,
      suggestions: new InMemorySuggestionStore({ clock }),
      confirmationKey: new ConfirmationKey("test-confirmation-key-long-enough"),
      ...(ownerEmail && { ownerEmail }),
      logger: {
        ...SERVED_LOGGER,
        stream: new Writable({
          write(chunk, _encoding, done) {
            logs.push(String(chunk));
            done();
          },
        }),
      },
      ...(enabled && {
        passwordSignIn: {
          throttle: new InMemoryPasswordThrottleStore(SECRET),
          hasher: { ...hasher, hash },
        },
      }),
    }),
    ORIGIN,
  );
  t.after(() => app.close());

  async function account(
    id: string,
    credentials: Credential | readonly Credential[],
    passwordHash?: string,
  ) {
    return voters.create(
      {
        id,
        community: null,
        assurance: "email",
        claimedAt: clock(),
        proofEmailsOptIn: false,
        sessionGeneration: 3,
      },
      credentials,
      passwordHash === undefined
        ? undefined
        : { hash: passwordHash, setAt: clock() },
    );
  }
  const email = (value: string): Credential => ({
    kind: "email",
    value,
    verifiedAt: clock(),
  });
  /** A session signed in just now, as redeem or password sign-in issue. */
  const session = async (voterId: string) =>
    signer.sign(voterId, (await voters.byId(voterId))?.sessionGeneration);
  const set = (
    cookie: string | undefined,
    payload: object = { password: PASSWORD },
  ) =>
    app.inject({
      method: "POST",
      url: SET,
      payload,
      ...(cookie && { cookies: { [names.session]: cookie } }),
    });
  const remove = (cookie: string | undefined) =>
    app.inject({
      method: "POST",
      url: REMOVE,
      ...(cookie && { cookies: { [names.session]: cookie } }),
    });
  const me = (cookie: string) =>
    app.inject({ url: "/api/me", cookies: { [names.session]: cookie } });
  const sessionFrom = (response: Awaited<ReturnType<typeof app.inject>>) =>
    response.cookies.find((cookie) => cookie.name === names.session);

  return {
    app,
    account,
    advance,
    claims,
    clock,
    email,
    faults,
    gate,
    hash,
    hasher,
    logs,
    mailer,
    me,
    remove,
    session,
    sessionFrom,
    set,
    signer,
    voters,
    duringHash: (hook: () => Promise<void>) => {
      duringHash = hook;
    },
  };
}

test("setting_a_password_keeps_this_session_and_its_issue_time_ends_the_others_and_notifies_every_address", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-ada", [
    h.email(EMAIL),
    h.email(SECOND),
  ]);
  const other = await h.session(voter.id);
  h.advance(60_000);
  const cookie = await h.session(voter.id);
  const before = h.signer.verify(cookie);
  assert.ok(before);
  assert.deepEqual((await h.me(cookie)).json(), {
    voter: { id: voter.id, email: EMAIL, community: null },
    hasPassword: false,
    owner: false,
  });

  h.advance(30_000);
  const saved = await h.set(cookie);
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(saved.json(), { status: "saved" });
  assert.equal(saved.headers["cache-control"], "no-store");
  const reissued = h.sessionFrom(saved);
  assert.ok(reissued);
  // Same issue time and expiry, the new generation: setting does not freshen.
  assert.deepEqual(h.signer.verify(reissued.value), {
    ...before,
    generation: 4,
  });
  assert.deepEqual(reissued.expires, before.expiresAt);
  assert.equal(reissued.httpOnly, true);
  assert.equal(reissued.secure, true);
  assert.equal(reissued.sameSite, "Lax");

  assert.equal((await h.me(reissued.value)).json().hasPassword, true);
  assert.equal((await h.me(cookie)).statusCode, 401);
  assert.equal((await h.me(other)).statusCode, 401);
  const stored = await h.voters.getPasswordWithGeneration(voter.id);
  assert.ok(stored);
  assert.equal(stored.sessionGeneration, 4);
  assert.deepEqual(stored.setAt, h.clock());
  assert.equal(await h.hasher.verify(PASSWORD, stored.hash), true);

  for (const address of [EMAIL, SECOND]) {
    const sent = h.mailer.lastTo(address);
    assert.equal(sent?.kind, "account-notice");
    assert.equal(sent?.subject, "Your Pulse password");
    assert.equal(sent?.body, notice("set"));
  }
  assert.ok(h.logs.some((line) => line.includes('"msg":"password:set"')));

  // A change says so, and again keeps the original issue time.
  const changed = await h.set(reissued.value, { password: OTHER_PASSWORD });
  assert.equal(changed.statusCode, 200);
  const again = h.sessionFrom(changed);
  assert.deepEqual(h.signer.verify(again?.value), {
    ...before,
    generation: 5,
  });
  assert.equal(h.mailer.lastTo(EMAIL)?.body, notice("changed"));
  assert.equal(h.mailer.lastTo(SECOND)?.body, notice("changed"));
  const replaced = await h.voters.getPassword(voter.id);
  assert.equal(await h.hasher.verify(OTHER_PASSWORD, replaced!.hash), true);
  assert.equal(await h.hasher.verify(PASSWORD, replaced!.hash), false);
  assert.ok(h.logs.some((line) => line.includes('"msg":"password:changed"')));
});

test("a_session_issued_ten_minutes_ago_must_sign_in_again_and_a_change_never_freshens_it", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-ada", h.email(EMAIL));
  const cookie = await h.session(voter.id);

  h.advance(RECENT_SIGN_IN_MS - 1_000);
  const saved = await h.set(cookie);
  assert.equal(saved.statusCode, 200);
  const reissued = h.sessionFrom(saved)!.value;

  h.advance(1_000);
  for (const response of [await h.set(reissued), await h.remove(reissued)]) {
    assert.equal(response.statusCode, 403);
    assert.deepEqual(response.json(), {
      error: "reauth_required",
      message: "Sign in again to set, change or remove your password.",
    });
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(response.cookies, []);
  }
  // Nothing changed, and the stale session itself still works elsewhere.
  assert.equal(h.hash.mock.callCount(), 1);
  assert.equal((await h.me(reissued)).json().hasPassword, true);
  assert.equal(
    (await h.voters.getPasswordWithGeneration(voter.id))?.sessionGeneration,
    4,
  );
});

test("a_session_issued_thirty_seconds_ahead_counts_as_recent", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-ada", h.email(EMAIL));
  h.advance(30_000);
  const cookie = await h.session(voter.id);
  h.advance(-30_000);
  assert.equal((await h.set(cookie)).statusCode, 200);
});

test("a_session_issued_two_hours_ahead_requires_reauthentication", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-ada", h.email(EMAIL));
  const twoHours = 2 * 60 * 60 * 1000;
  h.advance(twoHours);
  const cookie = await h.session(voter.id);
  h.advance(-twoHours);
  const response = await h.set(cookie);
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error, "reauth_required");
  assert.equal(h.hash.mock.callCount(), 0);
});

test("signed_out_and_revoked_sessions_are_refused_before_anything_is_read", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-ada", h.email(EMAIL));
  const cookie = await h.session(voter.id);
  await h.voters.advanceSessionGeneration(voter.id);
  for (const presented of [undefined, cookie, "forged.value"]) {
    for (const response of [
      await h.set(presented),
      await h.remove(presented),
    ]) {
      assert.equal(response.statusCode, 401);
      assert.equal(response.json().error, "signed_out");
      assert.deepEqual(response.cookies, []);
    }
  }
  assert.equal(h.hash.mock.callCount(), 0);
  assert.equal(h.mailer.sent.length, 0);
});

test("the_owner_cannot_set_a_password_but_can_remove_a_stale_one", async (t) => {
  const h = await setup(t, { ownerEmail: OWNER });
  const stale = await h.hasher.hash(PASSWORD);
  // Owner through a second address, as decision 12's "variable changed" case.
  const owner = await h.account(
    "account-owner",
    [h.email("alias@example.test"), h.email(OWNER)],
    stale,
  );
  const cookie = await h.session(owner.id);
  assert.deepEqual((await h.me(cookie)).json(), {
    voter: { id: owner.id, email: "alias@example.test", community: null },
    hasPassword: true,
    owner: true,
  });

  const refused = await h.set(cookie, { password: OTHER_PASSWORD });
  assert.equal(refused.statusCode, 403);
  assert.deepEqual(refused.json(), {
    error: "owner_no_password",
    message: "The owner account signs in with an emailed link.",
  });
  assert.equal(h.hash.mock.callCount(), 0);
  assert.equal((await h.voters.getPassword(owner.id))?.hash, stale);

  const removed = await h.remove(cookie);
  assert.equal(removed.statusCode, 200);
  assert.deepEqual(removed.json(), { status: "removed" });
  const reissued = h.sessionFrom(removed);
  assert.equal(h.signer.verify(reissued?.value)?.generation, 4);
  assert.deepEqual((await h.me(reissued!.value)).json().hasPassword, false);
  assert.equal(h.mailer.lastTo(OWNER)?.body, REMOVED_NOTICE);
  assert.equal(h.mailer.lastTo("alias@example.test")?.body, REMOVED_NOTICE);
});

test("removing_with_the_switch_off_still_works_and_setting_is_the_ordinary_404", async (t) => {
  const h = await setup(t, { enabled: false });
  const voter = await h.account("account-ada", h.email(EMAIL), "set-while-on");
  const other = await h.session(voter.id);
  const cookie = await h.session(voter.id);
  assert.equal((await h.me(cookie)).json().hasPassword, true);

  const set = await h.set(cookie);
  assert.equal(set.statusCode, 404);
  assert.equal(set.headers["cache-control"], "no-store");
  assert.equal(set.body, (await h.app.inject({ url: "/missing" })).body);
  assert.deepEqual(set.cookies, []);

  const removed = await h.remove(cookie);
  assert.equal(removed.statusCode, 200);
  assert.deepEqual(removed.json(), { status: "removed" });
  const reissued = h.sessionFrom(removed)!.value;
  assert.equal((await h.me(reissued)).json().hasPassword, false);
  assert.equal((await h.me(other)).statusCode, 401);
  assert.equal(h.mailer.lastTo(EMAIL)?.body, REMOVED_NOTICE);
  assert.equal(h.hash.mock.callCount(), 0);
});

test("removing_when_none_is_set_answers_200_and_changes_nothing", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-ada", h.email(EMAIL));
  const other = await h.session(voter.id);
  const cookie = await h.session(voter.id);
  const response = await h.remove(cookie);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: "removed" });
  assert.deepEqual(response.cookies, []);
  assert.equal((await h.me(other)).statusCode, 200);
  assert.equal(h.mailer.sent.length, 0);
});

test("removing_the_password_of_an_email_only_account_leaves_its_address_to_sign_in_with", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-ada", h.email(EMAIL), "only-hash");
  const removed = await h.remove(await h.session(voter.id));
  assert.equal(removed.statusCode, 200);
  assert.deepEqual(
    (await h.voters.credentials(voter.id)).map(({ kind, value }) => ({
      kind,
      value,
    })),
    [{ kind: "email", value: EMAIL }],
  );
  // The emailed link still signs this account in.
  const asked = await h.app.inject({
    method: "POST",
    url: "/api/sign-in",
    payload: { email: EMAIL },
  });
  assert.equal(asked.statusCode, 200);
  const token = new URL(h.mailer.lastTo(EMAIL)!.body).searchParams.get("token");
  const redeemed = await h.app.inject({
    method: "POST",
    url: "/api/sign-in/redeem",
    payload: { token },
  });
  assert.equal(redeemed.statusCode, 200);
  assert.equal(redeemed.json().voter.id, voter.id);
});

test("an_account_with_no_email_cannot_set_a_password", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-google", {
    kind: "google",
    value: "109876543210987654321",
    verifiedAt: h.clock(),
    params: {},
  });
  const response = await h.set(await h.session(voter.id));
  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.json(), {
    error: "email_required",
    message: "This account has no email address, so it cannot have a password.",
  });
  assert.equal(h.hash.mock.callCount(), 0);
  assert.equal(await h.voters.getPassword(voter.id), undefined);
});

test("password_rules_refuse_before_hashing_and_every_held_address_counts", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-ada", [
    h.email(EMAIL),
    h.email(SECOND),
  ]);
  const cookie = await h.session(voter.id);
  for (const [password, error, message] of [
    ["short", "too_short", "Use at least 8 characters."],
    [
      "password123",
      "too_common",
      "That password is too common. Choose another.",
    ],
    [
      "my second-address is long",
      "is_address",
      "Do not include your email address, or the part before the @, in your password.",
    ],
    [
      "I like pulse very much",
      "has_site_name",
      "Do not include the site's name (Pulse or Online Democracy) in your password.",
    ],
    [
      "tab\there and more",
      "invalid_character",
      "Use letters, numbers, symbols or spaces only.",
    ],
  ] as const) {
    const response = await h.set(cookie, { password });
    assert.equal(response.statusCode, 422, password);
    assert.deepEqual(response.json(), { error, message });
  }
  assert.equal(h.hash.mock.callCount(), 0);
  assert.equal(await h.voters.getPassword(voter.id), undefined);
});

test("origin_json_and_body_are_checked_and_the_per_ip_budget_is_ten_an_hour", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-ada", h.email(EMAIL));
  const cookie = await h.session(voter.id);
  const foreign = await h.app.inject({
    method: "POST",
    url: SET,
    headers: { origin: "https://other.test" },
    payload: { password: PASSWORD },
    cookies: { [names.session]: cookie },
  });
  assert.equal(foreign.statusCode, 403);
  assert.equal(foreign.json().error, "origin_not_allowed");
  const foreignRemove = await h.app.inject({
    method: "POST",
    url: REMOVE,
    headers: { origin: "https://other.test" },
    cookies: { [names.session]: cookie },
  });
  assert.equal(foreignRemove.json().error, "origin_not_allowed");
  for (const response of [
    await h.set(cookie, {}),
    await h.set(cookie, { password: 12345678 }),
    await h.app.inject({
      method: "POST",
      url: SET,
      payload: JSON.stringify({ password: PASSWORD }),
      headers: { "content-type": "text/plain" },
      cookies: { [names.session]: cookie },
    }),
  ]) {
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error, "bad_request");
  }
  assert.equal(h.hash.mock.callCount(), 0);
  assert.equal(await h.voters.getPassword(voter.id), undefined);

  // Four counted above; six more reach the route; the eleventh is limited
  // before the session is even read.
  for (let i = 0; i < 6; i++)
    assert.equal((await h.set(undefined)).statusCode, 401);
  const limited = await h.set(cookie);
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json().error, "too_many_requests");
  assert.equal(limited.headers["cache-control"], "no-store");
  assert.equal(h.hash.mock.callCount(), 0);
  assert.ok(h.logs.some((line) => line.includes('"msg":"refused:throttled"')));
});

test("removal_has_its_own_budget_of_ten_an_hour", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-ada", h.email(EMAIL), "kept");
  const cookie = await h.session(voter.id);
  for (let i = 0; i < 10; i++)
    assert.equal((await h.remove(undefined)).statusCode, 401);
  const limited = await h.remove(cookie);
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers["cache-control"], "no-store");
  assert.equal((await h.voters.getPassword(voter.id))?.hash, "kept");
});

test("a_full_hash_gate_answers_busy_and_writes_nothing", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-ada", h.email(EMAIL));
  const cookie = await h.session(voter.id);
  let release!: () => void;
  const held = h.gate.run(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  try {
    const busy = await h.set(cookie);
    assert.equal(busy.statusCode, 503);
    assert.deepEqual(busy.json(), {
      error: "busy",
      message: "Pulse is busy just now. Try again in a moment.",
    });
    assert.deepEqual(busy.cookies, []);
  } finally {
    release();
    await held;
  }
  assert.equal(await h.voters.getPassword(voter.id), undefined);
  assert.equal((await h.me(cookie)).statusCode, 200);
  assert.ok(h.logs.some((line) => line.includes('"msg":"refused:busy"')));
});

test("a_sign_out_everywhere_while_the_hash_runs_wins_and_nothing_is_saved", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-ada", h.email(EMAIL));
  const cookie = await h.session(voter.id);
  h.duringHash(async () => {
    await h.voters.advanceSessionGeneration(voter.id);
  });
  const response = await h.set(cookie);
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error, "signed_out");
  assert.deepEqual(response.cookies, []);
  assert.equal(await h.voters.getPassword(voter.id), undefined);
  assert.equal((await h.voters.byId(voter.id))?.sessionGeneration, 4);
  assert.equal(h.mailer.sent.length, 0);
});

test("a_failed_notice_is_logged_by_class_only_and_the_change_stands", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-ada", [
    h.email(EMAIL),
    h.email(SECOND),
  ]);
  t.mock.method(h.mailer, "sendAccountNotice", async (to: string) => {
    if (to === EMAIL) throw new Error(`could not deliver to ${to}`);
  });
  const response = await h.set(await h.session(voter.id));
  assert.equal(response.statusCode, 200);
  const reissued = h.sessionFrom(response);
  assert.ok(reissued);
  assert.equal(h.signer.verify(reissued.value)?.generation, 4);
  assert.ok(await h.voters.getPassword(voter.id));
  assert.equal(h.faults.length, 1);
  assert.doesNotMatch(JSON.stringify(h.faults), /example\.test/);
});

test(
  "a_pending_notice_does_not_delay_the_response_or_cookie",
  { timeout: 2_000 },
  async (t) => {
    const h = await setup(t);
    const voter = await h.account("account-ada", h.email(EMAIL));
    let finishNotice!: () => void;
    const delivery = new Promise<void>((resolve) => {
      finishNotice = resolve;
    });
    const send = t.mock.method(h.mailer, "sendAccountNotice", () => delivery);
    try {
      const response = await h.set(await h.session(voter.id));
      assert.equal(response.statusCode, 200);
      const reissued = h.sessionFrom(response);
      assert.ok(reissued);
      assert.equal(h.signer.verify(reissued.value)?.generation, 4);
      assert.equal(send.mock.callCount(), 1);
    } finally {
      finishNotice();
    }
  },
);

test("password_writes_reissue_the_cookie_when_a_post_commit_credential_read_would_fail", async (t) => {
  const h = await setup(t);
  const voter = await h.account("account-ada", h.email(EMAIL));
  const credentials = h.voters.credentials.bind(h.voters);
  let beforeWrite = voter.sessionGeneration;
  t.mock.method(h.voters, "credentials", async (id: string) => {
    if ((await h.voters.byId(id))?.sessionGeneration !== beforeWrite)
      throw new Error("credential lookup unavailable after commit");
    return credentials(id);
  });

  const saved = await h.set(await h.session(voter.id));
  assert.equal(saved.statusCode, 200);
  const afterSet = h.sessionFrom(saved);
  assert.ok(afterSet);
  assert.equal(h.signer.verify(afterSet.value)?.generation, 4);
  assert.equal(h.mailer.lastTo(EMAIL)?.body, notice("set"));

  beforeWrite = 4;
  const removed = await h.remove(afterSet.value);
  assert.equal(removed.statusCode, 200);
  const afterRemove = h.sessionFrom(removed);
  assert.ok(afterRemove);
  assert.equal(h.signer.verify(afterRemove.value)?.generation, 5);
  assert.equal(h.mailer.lastTo(EMAIL)?.body, REMOVED_NOTICE);
});

test("no_password_hash_address_or_account_id_reaches_a_log_line", async (t) => {
  const h = await setup(t, { ownerEmail: OWNER });
  const voter = await h.account("account-ada", h.email(EMAIL));
  const owner = await h.account("account-owner", h.email(OWNER));
  const cookie = await h.session(voter.id);
  await h.set(cookie, { password: "short" });
  const next = h.sessionFrom(await h.set(cookie))!.value;
  const latest = h.sessionFrom(
    await h.set(next, { password: OTHER_PASSWORD }),
  )!.value;
  await h.set(await h.session(owner.id), { password: OTHER_PASSWORD });
  const stored = (await h.voters.getPassword(voter.id))!.hash;
  assert.equal((await h.remove(latest)).statusCode, 200);
  const log = h.logs.join("");
  assert.ok(log.includes('"msg":"refused:rule"'));
  assert.ok(log.includes('"msg":"refused:owner"'));
  for (const secret of [
    PASSWORD,
    OTHER_PASSWORD,
    "short",
    stored,
    "@example.test",
    voter.id,
    owner.id,
    "$scrypt$",
  ]) {
    assert.equal(log.includes(secret), false, secret);
  }
});

test("the_reset_intent_words_the_link_for_choosing_a_password_and_adds_the_hint", async (t) => {
  const h = await setup(t, { ownerEmail: OWNER });
  await h.account("account-owner", h.email(OWNER));
  const ask = (payload: object) =>
    h.app.inject({ method: "POST", url: "/api/sign-in", payload });

  const asked = await ask({ email: EMAIL, intent: "reset" });
  assert.equal(asked.statusCode, 200);
  assert.deepEqual(asked.json(), {
    status: "sent",
    message: "Check your email for a link to sign in.",
  });
  const mail = h.mailer.lastTo(EMAIL);
  assert.equal(mail?.subject, claimMailText("reset").subject);
  assert.equal(mail?.intro, "Use this link to sign in and choose a password.");
  const link = new URL(mail!.body);
  assert.equal(link.searchParams.get("then"), "password");
  const token = link.searchParams.get("token");
  assert.ok(token);

  // An ordinary link: it works with no signup cookie, and the fresh session
  // it gives is recent enough to choose a password.
  const redeemed = await h.app.inject({
    method: "POST",
    url: "/api/sign-in/redeem",
    payload: { token },
  });
  assert.equal(redeemed.statusCode, 200);
  const cookie = h.sessionFrom(redeemed)!.value;
  assert.equal((await h.set(cookie)).statusCode, 200);

  // The owner's address gets the ordinary email: it cannot choose one.
  assert.equal((await ask({ email: OWNER, intent: "reset" })).statusCode, 200);
  const ownerMail = h.mailer.lastTo(OWNER);
  assert.equal(ownerMail?.intro, claimMailText().intro);
  assert.equal(new URL(ownerMail!.body).searchParams.get("then"), null);

  // Within /api/sign-in's own budget of ten an hour per client.
  for (const intent of ["signup", null, 1]) {
    const refused = await ask({ email: EMAIL, intent });
    assert.equal(refused.statusCode, 400, String(intent));
    assert.equal(refused.json().error, "bad_request");
  }
  // Reset links share the ordinary link cap of three.
  await ask({ email: "cap@example.test", intent: "reset" });
  await ask({ email: "cap@example.test" });
  await ask({ email: "cap@example.test", intent: "reset" });
  const capped = await ask({ email: "cap@example.test", intent: "reset" });
  assert.equal(capped.statusCode, 429);
  assert.equal(capped.json().error, "link_already_sent");
});

test("a_failed_reset_owner_lookup_leaves_the_shared_link_cap_available", async (t) => {
  const h = await setup(t, { ownerEmail: OWNER });
  const failure = t.mock.method(h.voters, "byCredential", async () => {
    throw new Error("owner lookup unavailable");
  });
  const ask = (payload: object) =>
    h.app.inject({ method: "POST", url: "/api/sign-in", payload });

  assert.equal((await ask({ email: EMAIL, intent: "reset" })).statusCode, 500);
  assert.equal(h.mailer.sent.length, 0);
  failure.mock.restore();
  for (let i = 0; i < 3; i++)
    assert.equal((await ask({ email: EMAIL })).statusCode, 200);
  const capped = await ask({ email: EMAIL });
  assert.equal(capped.statusCode, 429);
  assert.equal(capped.json().error, "link_already_sent");
});

test("the_owner_accounts_alias_gets_ordinary_reset_mail_without_a_hint", async (t) => {
  const h = await setup(t, { ownerEmail: OWNER });
  await h.account("account-owner", [h.email(OWNER), h.email(SECOND)]);
  const asked = await h.app.inject({
    method: "POST",
    url: "/api/sign-in",
    payload: { email: SECOND, intent: "reset" },
  });
  assert.equal(asked.statusCode, 200);
  const mail = h.mailer.lastTo(SECOND);
  assert.ok(mail);
  assert.equal(mail.intro, claimMailText().intro);
  assert.equal(new URL(mail.body).searchParams.has("then"), false);
});

test("with_the_switch_off_the_reset_intent_sends_the_ordinary_link", async (t) => {
  const h = await setup(t, { enabled: false });
  const asked = await h.app.inject({
    method: "POST",
    url: "/api/sign-in",
    payload: { email: EMAIL, intent: "reset" },
  });
  assert.equal(asked.statusCode, 200);
  const mail = h.mailer.lastTo(EMAIL);
  assert.equal(mail?.subject, claimMailText().subject);
  assert.equal(mail?.intro, claimMailText().intro);
  assert.equal(new URL(mail!.body).searchParams.get("then"), null);
  const refused = await h.app.inject({
    method: "POST",
    url: "/api/sign-in",
    payload: { email: EMAIL, intent: "other" },
  });
  assert.equal(refused.statusCode, 400);
});

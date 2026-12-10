import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createServer, type ServerDeps } from "../src/http/server.js";
import { cookieNames, SessionSigner } from "../src/http/session.js";
import {
  DomainAllowlist,
  StaticDomainSource,
} from "../src/identity/allowlist.js";
import { ClaimService, hashToken } from "../src/identity/claim.js";
import { ConsoleMailer, MailSendError } from "../src/identity/mailer.js";
import {
  createPasswordHasher,
  HashGateFullError,
} from "../src/identity/password.js";
import {
  InMemoryClaimStore,
  InMemoryPasswordThrottleStore,
  InMemoryVoterStore,
} from "../src/identity/store.js";
import { SERVED_LOGGER } from "../src/main.js";
import { ConfirmationKey } from "../src/voting/confirmation.js";
import { InMemoryVotingStore } from "../src/voting/store.js";
import { InMemorySuggestionStore } from "../src/voting/suggestions.js";
import { sendOriginLikeABrowser } from "./support/origin.js";

const ORIGIN = "https://pulse.test";
const EMAIL = "ada@example.test";
const PASSWORD = "Midnight train at 7";
const SECRET = "test-secret-that-is-long-enough-x";
const names = cookieNames(true);

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function setup(
  t: TestContext,
  {
    ownerEmail,
    mailer = new ConsoleMailer(() => {}),
    logger,
    beforeHash,
  }: {
    ownerEmail?: string;
    mailer?: ConsoleMailer;
    logger?: ServerDeps["logger"];
    beforeHash?: (call: number) => Promise<void>;
  } = {},
) {
  let now = new Date("2026-11-30T12:00:00Z");
  let hashCalls = 0;
  let busy = false;
  const clock = () => now;
  const signer = new SessionSigner(SECRET, { clock });
  const hasher = createPasswordHasher({ params: { ln: 4, r: 1, p: 1 } });
  const voters = new InMemoryVoterStore();
  const votes = new InMemoryVotingStore(clock);
  const claims = new InMemoryClaimStore(voters);
  const log = t.mock.fn();
  const start = async (enabled: boolean) => {
    const service = new ClaimService(
      {
        membership: new DomainAllowlist(
          new StaticDomainSource([
            { domain: "both.test", community: "one" },
            { domain: "both.test", community: "two" },
          ]),
        ),
        voters,
        claims,
        mailer,
        linkFor: (token) => `${ORIGIN}/sign-in?token=${token}`,
      },
      { clock, log },
    );
    const app = await createServer({
      claims: service,
      voters,
      votes,
      signer,
      clock,
      webOrigin: ORIGIN,
      suggestions: new InMemorySuggestionStore({ clock }),
      confirmationKey: new ConfirmationKey("test-confirmation-key-long-enough"),
      ...(logger && { logger }),
      ...(enabled && {
        passwordSignIn: {
          ...(ownerEmail && { ownerEmail }),
          throttle: new InMemoryPasswordThrottleStore(SECRET),
          hasher: {
            ...hasher,
            async hash(password) {
              hashCalls++;
              await beforeHash?.(hashCalls);
              if (busy) throw new HashGateFullError();
              return hasher.hash(password);
            },
          },
        },
      }),
    });
    t.after(() => app.close());
    return sendOriginLikeABrowser(app, ORIGIN);
  };
  const app = await start(true);
  const post = (
    url: string,
    payload: object,
    cookies?: Record<string, string>,
  ) =>
    app.inject({ method: "POST", url, payload, ...(cookies && { cookies }) });
  const signUp = (email = EMAIL) =>
    post("/api/sign-up", { email, password: PASSWORD });
  const tokenFor = (email = EMAIL) => {
    const message = mailer.lastTo(email);
    assert.ok(message);
    const token = new URL(message.body).searchParams.get("token");
    assert.ok(token);
    return token;
  };

  const confirm = (token: string, cookies?: Record<string, string>) =>
    post("/api/sign-in/redeem", { token }, cookies);
  async function signIn() {
    assert.equal(
      (await post("/api/sign-in", { email: EMAIL })).statusCode,
      200,
    );
    return confirm(tokenFor());
  }

  return {
    app,
    start,
    clock,
    voters,
    votes,
    claims,
    signer,
    hasher,
    mailer,
    log,
    post,
    signUp,
    tokenFor,
    confirm,
    signIn,
    hashCalls: () => hashCalls,
    fillGate: () => {
      busy = true;
    },
    advance(seconds: number) {
      now = new Date(now.getTime() + seconds * 1000);
    },
  };
}

test("only_the_signing_up_browser_can_preview_and_confirm_and_its_vote_is_confirmed", async (t) => {
  const h = await setup(t);
  const sent = await h.signUp();
  assert.equal(sent.statusCode, 200);
  assert.equal(sent.headers["cache-control"], "no-store");
  assert.deepEqual(sent.json(), {
    status: "sent",
    message: "Check your email on this device to confirm your account.",
  });
  const [signup] = sent.cookies;
  assert.ok(signup);
  const { value: signupCookie, ...attributes } = signup;
  assert.deepEqual(attributes, {
    name: names.signup,
    httpOnly: true,
    secure: true,
    path: "/",
    sameSite: "Lax",
    maxAge: 900,
  });
  assert.equal(Buffer.from(signupCookie, "base64url").length, 32);
  const token = h.tokenFor();
  const tokenHash = hashToken(token);
  assert.equal(
    (await h.claims.byTokenHash(tokenHash))?.pendingPassword?.binding,
    hashToken(signupCookie),
  );
  assert.equal(await h.voters.byCredential("email", EMAIL), undefined);

  const url = `/api/sign-in/redeem?token=${token}`;
  for (const cookies of [{}, { [names.signup]: "another-browser" }]) {
    for (const refused of [
      await h.app.inject({ url, cookies }),
      await h.confirm(token, cookies),
    ]) {
      assert.equal(refused.statusCode, 409);
      assert.equal(refused.headers["cache-control"], "no-store");
      assert.equal(refused.json().error, "open_on_signup_device");
      assert.equal(refused.cookies.length, 0);
    }
  }
  assert.equal(await h.voters.byCredential("email", EMAIL), undefined);
  assert.equal(await h.claims.wasUsed(tokenHash), false);

  await h.votes.createPoll({
    id: "poll",
    question: "Try it?",
    choices: ["Yes", "No"],
    method: "single",
  });
  const cast = await h.post("/api/polls/poll/votes", { ballot: [0] });
  assert.equal(cast.statusCode, 200);
  const ballot = cast.cookies.find((cookie) => cookie.name === names.ballot);
  assert.ok(ballot);

  const cookies = {
    [names.signup]: signupCookie,
    [names.ballot]: ballot.value,
  };
  const preview = await h.app.inject({ url, cookies });
  assert.deepEqual(preview.json(), { status: "ready", email: EMAIL });
  assert.equal(preview.cookies.length, 0);
  const confirmed = await h.confirm(token, cookies);
  assert.equal(confirmed.statusCode, 200);
  const voter = await h.voters.byCredential("email", EMAIL);
  assert.ok(voter);
  assert.deepEqual(confirmed.json(), {
    status: "signed_in",
    firstTime: true,
    password: "saved",
    voter: { id: voter.id, email: EMAIL, community: null },
  });
  const snapshot = await h.voters.getPasswordWithGeneration(voter.id);
  assert.equal(snapshot?.sessionGeneration, 0);
  assert.equal(await h.hasher.verify(PASSWORD, snapshot?.hash ?? null), true);
  assert.equal(
    h.signer.verify(
      confirmed.cookies.find((cookie) => cookie.name === names.session)?.value,
    )?.generation,
    0,
  );
  assert.equal(
    confirmed.cookies.some((cookie) => cookie.name === names.signup),
    false,
  );
  assert.equal(h.mailer.sent.length, 1);
  assert.equal(await h.claims.byTokenHash(tokenHash), undefined);
  assert.equal(await h.claims.wasUsed(tokenHash), true);
  assert.equal((await h.confirm(token, cookies)).json().error, "already_used");
  const results = await h.app.inject("/api/polls/poll/results");
  assert.equal(results.json().confirmedVoters, 1);
});

test("a_later_signup_replaces_the_binding_and_an_unspent_link_expires_in_15_minutes", async (t) => {
  const h = await setup(t);
  await h.signUp();
  const first = h.tokenFor();
  const second = await h.signUp("sam@example.test");
  const token = h.tokenFor("sam@example.test");
  const cookies = { [names.signup]: second.cookies[0]!.value };
  assert.equal((await h.confirm(first, cookies)).statusCode, 409);
  h.advance(900);
  const expired = await h.confirm(token, cookies);
  assert.equal(expired.statusCode, 410);
  assert.equal(expired.json().error, "expired");
  assert.equal(await h.claims.byTokenHash(hashToken(token)), undefined);
});

test("with_the_switch_off_pending_signup_redeems_like_a_link_and_signup_is_unavailable", async (t) => {
  const h = await setup(t);
  await h.signUp();
  const token = h.tokenFor();
  const off = await h.start(false);
  const providers = await off.inject("/api/sign-in/providers");
  assert.deepEqual(providers.json(), { password: false });
  assert.equal(providers.headers["cache-control"], "no-store");
  assert.deepEqual((await h.app.inject("/api/sign-in/providers")).json(), {
    password: true,
  });
  const refused = await off.inject({
    method: "POST",
    url: "/api/sign-up",
    payload: { email: EMAIL, password: PASSWORD },
  });
  assert.equal(refused.statusCode, 404);
  assert.equal(refused.headers["cache-control"], "no-store");
  assert.deepEqual(
    (await off.inject(`/api/sign-in/redeem?token=${token}`)).json(),
    { status: "ready", email: EMAIL },
  );
  const confirmed = await off.inject({
    method: "POST",
    url: "/api/sign-in/redeem",
    payload: { token },
  });
  assert.equal(confirmed.statusCode, 200);
  assert.equal(confirmed.cookies[0]?.name, names.session);
  assert.equal(confirmed.json().password, undefined);
  assert.equal(
    await h.voters.getPassword(confirmed.json().voter.id),
    undefined,
  );
  assert.equal(h.hashCalls(), 1);
});

test("an_owner_signs_in_without_saving_the_pending_password", async (t) => {
  const h = await setup(t, { ownerEmail: EMAIL });
  const sent = await h.signUp();
  const confirmed = await h.confirm(h.tokenFor(), {
    [names.signup]: sent.cookies[0]!.value,
  });
  assert.equal(confirmed.statusCode, 200);
  assert.equal(confirmed.json().password, "owner");
  assert.equal(
    confirmed.cookies.some((cookie) => cookie.name === names.session),
    true,
  );
  assert.equal(
    confirmed.cookies.some((cookie) => cookie.name === names.signup),
    false,
  );
  assert.equal(
    await h.voters.getPassword(confirmed.json().voter.id),
    undefined,
  );
});

test("an_owner_qualifying_through_another_held_email_keeps_the_existing_password", async (t) => {
  const h = await setup(t, { ownerEmail: "owner@example.test" });
  const signedIn = await h.signIn();
  const id: string = signedIn.json().voter.id;
  await h.voters.attach(id, {
    kind: "email",
    value: "owner@example.test",
    verifiedAt: h.clock(),
  });
  const oldPassword = { hash: "old-hash", setAt: h.clock() };
  await h.voters.upsertPassword(id, oldPassword);

  const sent = await h.signUp();
  const confirmed = await h.confirm(h.tokenFor(), {
    [names.signup]: sent.cookies[0]!.value,
  });
  assert.equal(confirmed.json().password, "owner");
  assert.deepEqual(await h.voters.getPasswordWithGeneration(id), {
    ...oldPassword,
    sessionGeneration: 1,
  });
  assert.equal(h.mailer.sent.length, 2);
});

test("an_existing_password_changes_without_freshening_this_session_and_notices_follow_the_commit", async (t) => {
  const h = await setup(t);
  const signedIn = await h.signIn();
  const id: string = signedIn.json().voter.id;
  const older = await h.hasher.hash("older password");
  const generation = await h.voters.upsertPassword(id, {
    hash: older,
    setAt: h.clock(),
  });
  assert.equal(generation, 1);
  const session = h.signer.sign(id, generation);
  h.advance(1);
  const otherSession = h.signer.sign(id, generation);
  await h.voters.attach(id, {
    kind: "email",
    value: "second@example.test",
    verifiedAt: h.clock(),
  });
  const notice = t.mock.method(
    h.mailer,
    "sendAccountNotice",
    async (to: string, subject: string, body: string) => {
      assert.equal(
        (await h.voters.getPasswordWithGeneration(id))?.sessionGeneration,
        2,
      );
      if (to === EMAIL) throw new Error("internal mail diagnostic");
      await ConsoleMailer.prototype.sendAccountNotice.call(
        h.mailer,
        to,
        subject,
        body,
      );
    },
  );
  const sent = await h.signUp(" ADA@Example.test ");
  assert.equal(sent.json().status, "sent");
  assert.match(
    h.mailer.lastTo(EMAIL)?.intro ?? "",
    /^You already have a Pulse account\. Open this link on the device and browser you signed up on/,
  );
  const confirmed = await h.confirm(h.tokenFor(), {
    [names.signup]: sent.cookies[0]!.value,
    [names.session]: session,
  });
  assert.equal(confirmed.statusCode, 200);
  assert.equal(confirmed.json().firstTime, false);
  assert.equal(confirmed.json().password, "saved");
  const replacement = confirmed.cookies.find(
    (cookie) => cookie.name === names.session,
  );
  const former = h.signer.verify(session);
  assert.ok(former);
  assert.deepEqual(h.signer.verify(replacement?.value), {
    ...former,
    generation: 2,
  });
  assert.deepEqual(replacement?.expires, former.expiresAt);
  const me = (value: string) =>
    h.app.inject({ url: "/api/me", cookies: { [names.session]: value } });
  assert.equal((await me(replacement!.value)).statusCode, 200);
  assert.equal((await me(otherSession)).statusCode, 401);
  const newHash = (await h.voters.getPassword(id))?.hash ?? null;
  assert.equal(await h.hasher.verify(PASSWORD, newHash), true);
  assert.equal(await h.hasher.verify("older password", newHash), false);
  assert.deepEqual(notice.mock.calls.map((call) => call.arguments[0]).sort(), [
    EMAIL,
    "second@example.test",
  ]);
  assert.equal(h.mailer.lastTo("second@example.test")?.kind, "account-notice");
  assert.equal(
    h.mailer.lastTo("second@example.test")?.body,
    "A password was changed on your Pulse account. If this was not you, sign in with an emailed link from the sign-in page and remove it.",
  );
  assert.equal(h.log.mock.callCount(), 1);
  assert.doesNotMatch(
    JSON.stringify(h.log.mock.calls[0]?.arguments),
    /internal mail diagnostic/,
  );
});

test("a_full_signup_cap_and_a_paused_password_throttle_leave_an_ordinary_link_usable", async (t) => {
  const h = await setup(t);
  for (let i = 0; i < 3; i++) assert.equal((await h.signUp()).statusCode, 200);
  assert.equal((await h.signUp()).json().error, "link_already_sent");
  assert.equal(h.hashCalls(), 3);
  const guess = () =>
    h.post("/api/sign-in/password", { email: EMAIL, password: "wrong" });
  for (let i = 0; i < 5; i++) assert.equal((await guess()).statusCode, 401);
  assert.equal((await guess()).json().error, "too_many_attempts");
  h.fillGate();
  const confirmed = await h.signIn();
  assert.equal(confirmed.statusCode, 200);
  assert.equal(confirmed.json().password, undefined);
  assert.equal(h.hashCalls(), 3);
});

test("origin_json_body_password_rules_and_community_are_checked_before_the_hash_gate", async (t) => {
  const h = await setup(t);
  h.fillGate();
  const foreign = await h.app.inject({
    method: "POST",
    url: "/api/sign-up",
    headers: { origin: "https://elsewhere.test" },
    payload: "{",
  });
  assert.equal(foreign.statusCode, 403);
  assert.equal(foreign.headers["cache-control"], "no-store");
  const plain = await h.app.inject({
    method: "POST",
    url: "/api/sign-up",
    headers: { "content-type": "text/plain" },
    payload: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  assert.equal(plain.statusCode, 400);
  const signup = (body: object) => h.post("/api/sign-up", body);
  for (const [body, error] of [
    [{ email: EMAIL }, "bad_request"],
    [{ email: "invalid", password: PASSWORD }, "invalid_email"],
    [{ email: "ada@both.test", password: "short" }, "too_short"],
    [
      { email: EMAIL, password: PASSWORD, community: "unknown" },
      "unknown_community",
    ],
  ] as const) {
    assert.equal((await signup(body)).json().error, error);
  }
  const choose = await signup({ email: "ada@both.test", password: PASSWORD });
  assert.equal(choose.statusCode, 422);
  assert.deepEqual(choose.json().communities, [{ id: "one" }, { id: "two" }]);
  assert.equal(h.hashCalls(), 0);
  const busy = await signup({ email: EMAIL, password: PASSWORD });
  assert.equal(busy.statusCode, 503);
  assert.equal(busy.json().error, "busy");
  assert.equal(h.hashCalls(), 1);
  assert.equal(h.mailer.sent.length, 0);
});

test("a_failed_memory_account_update_leaves_the_signup_and_opt_in_untouched", async (t) => {
  const h = await setup(t);
  await h.voters.create(
    {
      id: "at-generation-limit",
      community: null,
      assurance: "email",
      claimedAt: h.clock(),
      proofEmailsOptIn: false,
      sessionGeneration: Number.MAX_SAFE_INTEGER,
    },
    { kind: "email", value: EMAIL, verifiedAt: h.clock() },
  );
  const sent = await h.post("/api/sign-up", {
    email: EMAIL,
    password: PASSWORD,
    proofEmailsOptIn: true,
  });
  const token = h.tokenFor();
  const cookies = { [names.signup]: sent.cookies[0]!.value };
  assert.equal((await h.confirm(token, cookies)).statusCode, 500);
  assert.equal(
    (await h.app.inject({ url: `/api/sign-in/redeem?token=${token}`, cookies }))
      .statusCode,
    200,
  );
  assert.equal(await h.claims.wasUsed(hashToken(token)), false);
  const voter = await h.voters.byCredential("email", EMAIL);
  assert.equal(voter?.proofEmailsOptIn, false);
  assert.equal(voter.sessionGeneration, Number.MAX_SAFE_INTEGER);
  assert.equal(await h.voters.getPassword(voter.id), undefined);
  assert.equal(h.mailer.sent.length, 1);
});

test("concurrent_signups_reserve_before_hashing_and_a_failed_hash_releases_its_slot", async (t) => {
  const held = signal();
  const threeHashing = signal();
  const h = await setup(t, {
    async beforeHash(call) {
      if (call === 3) threeHashing.resolve();
      if (call <= 3) await held.promise;
      if (call === 1) throw new HashGateFullError();
    },
  });
  const other = await h.start(true);
  const request = () =>
    other.inject({
      method: "POST",
      url: "/api/sign-up",
      payload: { email: "ADA@EXAMPLE.TEST", password: PASSWORD },
    });
  const pending = [h.signUp(), request(), h.signUp()];
  try {
    await Promise.race([
      threeHashing.promise,
      ...pending.map((reply) =>
        reply.then(() => {
          assert.fail("a signup completed before all three reached the hasher");
        }),
      ),
    ]);
    const capped = await request();
    assert.equal(capped.statusCode, 429);
    assert.equal(capped.json().error, "link_already_sent");
    assert.equal(h.hashCalls(), 3);
    assert.equal(h.mailer.sent.length, 0);
    assert.equal((await h.signIn()).statusCode, 200);
  } finally {
    held.resolve();
    await Promise.allSettled(pending);
  }
  const replies = await Promise.all(pending);
  assert.deepEqual(
    replies.map((reply) => reply.statusCode).sort(),
    [200, 200, 503],
  );
  assert.equal((await request()).statusCode, 200);
  assert.equal(h.hashCalls(), 4);
});

test("a_delayed_confirmation_response_preserves_a_newer_browser_binding", async (t) => {
  const h = await setup(t);
  await h.signIn();
  const first = await h.signUp();
  const notifying = signal();
  const release = signal();
  t.mock.method(h.mailer, "sendAccountNotice", async () => {
    notifying.resolve();
    await release.promise;
  });
  const older = h.confirm(h.tokenFor(), {
    [names.signup]: first.cookies[0]!.value,
  });
  const browserCookies: Record<string, string> = {};
  const apply = (reply: Awaited<typeof older>) => {
    for (const cookie of reply.cookies)
      browserCookies[cookie.name] = cookie.value;
  };
  let newerToken: string;
  try {
    await Promise.race([
      notifying.promise,
      older.then(() => {
        assert.fail("the confirmation completed before sending its notice");
      }),
    ]);
    apply(await h.signUp("sam@example.test"));
    newerToken = h.tokenFor("sam@example.test");
  } finally {
    release.resolve();
    const response = await older;
    assert.equal(response.statusCode, 200);
    apply(response);
  }
  assert.equal((await h.confirm(newerToken, browserCookies)).statusCode, 200);
});

test("new_and_existing_accounts_get_equal_public_signup_envelopes_and_one_hash_each", async (t) => {
  const h = await setup(t);
  const fresh = await h.signUp("sam@example.test");
  assert.equal(h.hashCalls(), 1);
  await h.signIn();
  assert.equal(h.hashCalls(), 1);
  const existing = await h.signUp(" ADA@EXAMPLE.TEST ");
  assert.equal(h.hashCalls(), 2);
  const envelope = (reply: typeof fresh) => ({
    status: reply.statusCode,
    body: reply.json(),
    cacheControl: reply.headers["cache-control"],
    cookies: reply.cookies.map(({ value, ...attributes }) => ({
      ...attributes,
      valueBytes: Buffer.from(value, "base64url").length,
    })),
  });
  assert.equal(fresh.statusCode, 200);
  assert.deepEqual(envelope(existing), envelope(fresh));
});

test("the_per_ip_budget_refuses_the_eleventh_request_before_hashing", async (t) => {
  const h = await setup(t);
  for (let i = 0; i < 10; i++) {
    assert.equal(
      (await h.post("/api/sign-up", { email: EMAIL, password: "short" }))
        .statusCode,
      422,
    );
  }
  const limited = await h.signUp();
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json().error, "too_many_requests");
  assert.equal(limited.headers["cache-control"], "no-store");
  assert.equal(h.hashCalls(), 0);
});

test("an_ambiguous_mail_failure_leaves_the_delivered_link_usable_and_logs_no_secrets", async (t) => {
  const mailer = new ConsoleMailer(() => {});
  let logged = "";
  const h = await setup(t, {
    mailer,
    logger: {
      ...SERVED_LOGGER,
      stream: {
        write(chunk: string) {
          logged += chunk;
        },
      },
    },
  });
  t.mock.method(mailer, "sendClaimLink", async (to: string, link: string) => {
    await ConsoleMailer.prototype.sendClaimLink.call(mailer, to, link);
    throw new MailSendError(`mistakenly quoted ${to} ${link} ${PASSWORD}`);
  });
  const response = await h.signUp();
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "send_failed");
  const cookie = response.cookies[0]!.value;
  const token = h.tokenFor();
  const confirmed = await h.confirm(token, { [names.signup]: cookie });
  assert.equal(confirmed.statusCode, 200);
  const hash = (await h.voters.getPassword(confirmed.json().voter.id))?.hash;
  for (const secret of [EMAIL, PASSWORD, cookie, token, hash]) {
    assert.ok(secret);
    assert.equal(logged.includes(secret), false);
    assert.equal(
      JSON.stringify(h.log.mock.calls[0]?.arguments).includes(secret),
      false,
    );
  }
});

test("a_signup_confirmed_for_a_link_only_account_says_the_password_was_set", async (t) => {
  // ADR-0052 decision 7 (#777 carry-over): the notice names what happened.
  const h = await setup(t);
  const id: string = (await h.signIn()).json().voter.id;
  assert.equal(await h.voters.getPassword(id), undefined);
  const sent = await h.signUp();
  const confirmed = await h.confirm(h.tokenFor(), {
    [names.signup]: sent.cookies[0]!.value,
  });
  assert.equal(confirmed.json().password, "saved");
  const notice = h.mailer.lastTo(EMAIL);
  assert.equal(notice?.kind, "account-notice");
  assert.equal(notice?.subject, "Your Pulse password");
  assert.equal(
    notice?.body,
    "A password was set on your Pulse account. If this was not you, sign in with an emailed link from the sign-in page and remove it.",
  );
});

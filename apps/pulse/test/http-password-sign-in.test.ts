import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { test, type TestContext } from "node:test";
import { createServer } from "../src/http/server.js";
import { cookieNames, SessionSigner } from "../src/http/session.js";
import {
  DomainAllowlist,
  StaticDomainSource,
} from "../src/identity/allowlist.js";
import { ClaimService } from "../src/identity/claim.js";
import { ConsoleMailer } from "../src/identity/mailer.js";
import { createPasswordHasher, HashGate } from "../src/identity/password.js";
import {
  InMemoryClaimStore,
  InMemoryPasswordThrottleStore,
  InMemoryVoterStore,
  PASSWORD_DAY_MS,
  PASSWORD_WINDOW_MS,
} from "../src/identity/store.js";
import { SERVED_LOGGER } from "../src/main.js";
import { ConfirmationKey } from "../src/voting/confirmation.js";
import { InMemorySuggestionStore } from "../src/voting/suggestions.js";
import { InMemoryVotingStore } from "../src/voting/store.js";
import { sendOriginLikeABrowser } from "./support/origin.js";

const ORIGIN = "https://pulse.test";
const EMAIL = "ada@example.test";
const PASSWORD = "Midnight train at 7";
const SECRET = "test-secret-that-is-long-enough-x";
const PATH = "/api/sign-in/password";
const names = cookieNames(true);
const oldCost = { ln: 4, r: 1, p: 1 };

async function setup(
  t: TestContext,
  {
    enabled = true,
    ownerEmail,
  }: {
    enabled?: boolean;
    ownerEmail?: string;
  } = {},
) {
  let now = new Date("2026-11-30T12:00:00Z");
  const clock = () => now;
  const advance = (ms: number) => {
    now = new Date(now.getTime() + ms);
  };
  const gate = new HashGate({ maxConcurrent: 1, maxQueued: 0 });
  const hasher = createPasswordHasher({
    gate,
    params: { ...oldCost, ln: 5 },
    floor: oldCost,
  });
  const voters = new InMemoryVoterStore();
  const throttle = new InMemoryPasswordThrottleStore(SECRET);
  const votes = new InMemoryVotingStore(clock);
  const signer = new SessionSigner(SECRET, { clock });
  const mailer = new ConsoleMailer(() => {});
  const claims = new ClaimService(
    {
      membership: new DomainAllowlist(new StaticDomainSource([])),
      voters,
      claims: new InMemoryClaimStore(voters),
      mailer,
      linkFor: (token) => `${ORIGIN}/sign-in?token=${token}`,
    },
    { clock },
  );
  let duringVerify: (() => Promise<void>) | undefined;
  const verify = t.mock.fn(
    async (
      run: typeof hasher.verify,
      password: string,
      stored: string | null,
    ) => {
      const [matches] = await Promise.all([
        run(password, stored),
        duringVerify?.(),
      ]);
      return matches;
    },
  );
  const hash = t.mock.fn((run: typeof hasher.hash, password: string) =>
    run(password),
  );
  const logs: string[] = [];
  const app = sendOriginLikeABrowser(
    await createServer({
      claims,
      voters,
      votes,
      signer,
      clock,
      webOrigin: ORIGIN,
      suggestions: new InMemorySuggestionStore({ clock }),
      confirmationKey: new ConfirmationKey("test-confirmation-key-long-enough"),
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
          throttle,
          ...(ownerEmail && { ownerEmail }),
          hasher: {
            ...hasher,
            withSlot: (work) =>
              hasher.withSlot((slot) =>
                work({
                  hash: (password) => hash(slot.hash, password),
                  verify: (password, stored) =>
                    verify(slot.verify, password, stored),
                }),
              ),
          },
        },
      }),
    }),
    ORIGIN,
  );
  t.after(() => app.close());

  async function account(email: string, hash?: string) {
    return voters.create(
      {
        id: `account-${email.split("@")[0]}`,
        community: null,
        assurance: "email",
        claimedAt: clock(),
        proofEmailsOptIn: false,
        sessionGeneration: 2,
      },
      { kind: "email", value: email, verifiedAt: clock() },
      hash === undefined ? undefined : { hash, setAt: clock() },
    );
  }
  const signIn = (
    email = EMAIL,
    password = PASSWORD,
    remoteAddress = "127.0.0.1",
  ) =>
    app.inject({
      method: "POST",
      url: PATH,
      payload: { email, password },
      remoteAddress,
    });
  const me = (cookie: string) =>
    app.inject({ url: "/api/me", cookies: { [names.session]: cookie } });

  return {
    app,
    account,
    advance,
    clock,
    gate,
    hash,
    hasher,
    logs,
    mailer,
    me,
    signIn,
    signer,
    throttle,
    verify,
    voters,
    votes,
    duringVerify: (hook: () => Promise<void>) => {
      duringVerify = hook;
    },
  };
}

test("password sign-in is the ordinary not-found response when switched off", async (t) => {
  const h = await setup(t, { enabled: false });
  const response = await h.signIn();
  assert.equal(response.statusCode, 404);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.body, (await h.app.inject({ url: "/missing" })).body);
  assert.equal(response.cookies.length, 0);
  assert.equal(h.hash.mock.callCount(), 0);
  assert.equal(h.verify.mock.callCount(), 0);
});

test("the enabled route issues a fresh session, confirms ballots, and clears the address throttle", async (t) => {
  const h = await setup(t);
  const hash = await h.hasher.hash(PASSWORD);
  const voter = await h.account(EMAIL, hash);
  await h.votes.createPoll({
    id: "poll",
    question: "Try it?",
    choices: ["Yes", "No"],
    method: "single",
  });
  const cast = await h.app.inject({
    method: "POST",
    url: "/api/polls/poll/votes",
    payload: { ballot: [0] },
  });
  assert.equal(cast.statusCode, 200);
  const ballot = cast.cookies.find((cookie) => cookie.name === names.ballot);
  assert.ok(ballot);

  for (let i = 0; i < 4; i++)
    assert.equal((await h.signIn(EMAIL, "wrong")).statusCode, 401);
  h.advance(1_000);
  const beforeSuccess = h.logs.length;
  const response = await h.app.inject({
    method: "POST",
    url: PATH,
    payload: { email: " ADA@EXAMPLE.TEST ", password: PASSWORD },
    cookies: { [names.ballot]: ballot.value },
  });
  assert.equal(response.statusCode, 200);
  const successLog = h.logs.slice(beforeSuccess).join("");
  assert.ok(successLog.includes('"msg":"signed_in"'));
  for (const privateValue of ["@example.test", PASSWORD, hash, voter.id]) {
    assert.equal(
      successLog.toLowerCase().includes(privateValue.toLowerCase()),
      false,
    );
  }
  assert.equal(response.headers["cache-control"], "no-store");
  assert.deepEqual(response.json(), {
    status: "signed_in",
    voter: { id: voter.id, email: EMAIL, community: null },
    firstTime: false,
  });
  const [session] = response.cookies;
  assert.ok(session);
  assert.equal(response.cookies.length, 1);
  const { value, ...attributes } = session;
  assert.deepEqual(attributes, {
    name: "__Host-pulse_session",
    secure: true,
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    maxAge: h.signer.ttlSeconds,
  });
  assert.equal(h.signer.verify(value)?.generation, 2);
  assert.deepEqual(h.signer.verify(value)?.issuedAt, h.clock());
  assert.equal((await h.me(value)).statusCode, 200);
  assert.equal((await h.votes.results("poll")).choices[0]?.confirmedCount, 1);
  assert.equal((await h.signIn(EMAIL, "wrong")).statusCode, 401);
  assert.equal(h.mailer.sent.length, 0);
});

test("credential refusals use one verification and identical responses, with private logs", async (t) => {
  const ownerEmail = "owner@example.test";
  const h = await setup(t, { ownerEmail });
  const hash = await createPasswordHasher({ params: oldCost }).hash(PASSWORD);
  const known = await h.account(EMAIL, hash);
  await h.account("link-only@example.test");
  const owner = await h.account(ownerEmail, hash);
  await h.voters.attach(owner.id, {
    kind: "email",
    value: "alias@example.test",
    verifiedAt: h.clock(),
  });

  const pending = "pending@example.test";
  const signup = await h.app.inject({
    method: "POST",
    url: "/api/sign-up",
    payload: { email: pending, password: PASSWORD },
  });
  assert.equal(signup.statusCode, 200);
  assert.equal(await h.voters.byCredential("email", pending), undefined);

  const lookup = t.mock.method(h.voters, "byCredential");
  const readPassword = t.mock.method(h.voters, "getPasswordWithGeneration");
  for (const [email, password, stored] of [
    ["unknown@example.test", PASSWORD, null],
    ["link-only@example.test", PASSWORD, null],
    [pending, PASSWORD, null],
    [EMAIL, "wrong password", hash],
    ["alias@example.test", PASSWORD, hash],
  ] as const) {
    const previous = h.verify.mock.callCount();
    const previousLookups = lookup.mock.callCount();
    const previousPasswordReads = readPassword.mock.callCount();
    const refused = await h.signIn(email, password);
    assert.equal(refused.statusCode, 401);
    assert.equal(refused.headers["cache-control"], "no-store");
    assert.deepEqual(refused.json(), {
      error: "invalid_credentials",
      message:
        "That email and password do not match. If you have just created an account, confirm it from the email we sent first.",
    });
    assert.deepEqual(refused.cookies, []);
    assert.equal(lookup.mock.callCount() - previousLookups, 2, email);
    assert.equal(
      readPassword.mock.callCount() - previousPasswordReads,
      1,
      email,
    );
    assert.equal(h.hash.mock.callCount(), 0);
    assert.equal(h.verify.mock.callCount(), previous + 1);
    assert.deepEqual(h.verify.mock.calls[previous]?.arguments.slice(1), [
      password,
      stored,
    ]);
  }
  const log = h.logs.join("");
  assert.equal(
    h.logs.filter((line) => line.includes('"msg":"refused:invalid"')).length,
    4,
  );
  assert.equal(
    h.logs.filter((line) => line.includes('"msg":"refused:owner"')).length,
    1,
  );
  for (const privateValue of [
    "@example.test",
    PASSWORD,
    "wrong password",
    hash,
    known.id,
    owner.id,
  ]) {
    assert.equal(log.includes(privateValue), false);
  }
});

test("IP limit, Origin and body checks run before the address throttle", async (t) => {
  const h = await setup(t);
  const attempt = t.mock.method(h.throttle, "recordAttempt");
  const foreign = () =>
    h.app.inject({
      method: "POST",
      url: PATH,
      headers: { origin: "https://other.test" },
      payload: { email: EMAIL, password: PASSWORD },
    });
  assert.equal((await foreign()).json().error, "origin_not_allowed");
  const missingOrigin = await h.app.inject({
    method: "POST",
    url: PATH,
    headers: { origin: undefined, "content-type": "application/json" },
    payload: "{",
  });
  assert.equal(missingOrigin.statusCode, 403);
  assert.equal(missingOrigin.json().error, "origin_not_allowed");
  assert.equal((await h.signIn("bad-address")).json().error, "invalid_email");
  for (const payload of [
    { email: EMAIL },
    JSON.stringify({ email: EMAIL, password: PASSWORD }),
  ]) {
    const response = await h.app.inject({ method: "POST", url: PATH, payload });
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error, "bad_request");
  }
  const oversized = await h.signIn(EMAIL, "x".repeat(1024 * 1024));
  assert.equal(oversized.statusCode, 413);
  assert.equal(oversized.json().error, "body_too_large");
  assert.equal(oversized.headers["cache-control"], "no-store");
  for (let i = 0; i < 14; i++) assert.equal((await foreign()).statusCode, 403);
  const limited = await foreign();
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json().error, "too_many_requests");
  assert.equal(limited.headers["cache-control"], "no-store");
  assert.ok(h.logs.some((line) => line.includes('"msg":"refused:throttled"')));
  assert.equal(attempt.mock.callCount(), 0);
  assert.equal(h.hash.mock.callCount(), 0);
  assert.equal(h.verify.mock.callCount(), 0);
});

test("unknown addresses share normalized short and daily limits before the hash gate", async (t) => {
  const h = await setup(t);
  const ip = (window: number) => `127.0.0.${window + 1}`;
  for (let window = 0; window < 4; window++) {
    for (let guess = 0; guess < 5; guess++) {
      assert.equal(
        (await h.signIn(EMAIL, PASSWORD, ip(window))).statusCode,
        401,
      );
    }
    const paused = await h.signIn(" ADA@EXAMPLE.TEST ", PASSWORD, ip(window));
    assert.equal(paused.statusCode, 429);
    assert.equal(paused.json().error, "too_many_attempts");
    h.advance(PASSWORD_WINDOW_MS);
  }
  assert.equal(
    (await h.signIn(EMAIL, PASSWORD, ip(4))).json().error,
    "too_many_attempts",
  );
  assert.equal(h.verify.mock.callCount(), 20);
  assert.equal(
    h.logs.filter((line) => line.includes('"msg":"refused:throttled"')).length,
    5,
  );
  h.advance(PASSWORD_DAY_MS - 4 * PASSWORD_WINDOW_MS);
  assert.equal((await h.signIn(EMAIL, PASSWORD, ip(4))).statusCode, 401);
  assert.equal(h.verify.mock.callCount(), 21);
  assert.equal(h.hash.mock.callCount(), 0);
});

test("a shared full hash gate refuses before account lookup and refunds the fifth reservation", async (t) => {
  const h = await setup(t);
  const lookup = t.mock.method(h.voters, "byCredential");
  const reserve = t.mock.method(h.throttle, "recordAttempt");
  const refund = t.mock.method(h.throttle, "refund");
  for (let i = 0; i < 4; i++) assert.equal((await h.signIn()).statusCode, 401);

  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const active = h.gate.run(() => held);
  try {
    const busy = await h.signIn();
    assert.equal(busy.statusCode, 503);
    assert.equal(busy.json().error, "busy");
    assert.equal(busy.headers["cache-control"], "no-store");
    assert.deepEqual(busy.cookies, []);
    assert.ok(h.logs.some((line) => line.includes('"msg":"refused:busy"')));
    assert.equal(reserve.mock.callCount(), 5);
    assert.equal(refund.mock.callCount(), 1);
    assert.equal(lookup.mock.callCount(), 4);
    assert.equal(h.verify.mock.callCount(), 4);
  } finally {
    release();
    await active;
  }
  assert.equal((await h.signIn()).statusCode, 401);

  const heldAgain = new Promise<void>((resolve) => {
    release = resolve;
  });
  const activeAgain = h.gate.run(() => heldAgain);
  const enterGate = t.mock.method(h.gate, "run");
  try {
    assert.equal(h.gate.active, h.gate.maxConcurrent);
    const paused = await h.signIn();
    assert.equal(paused.statusCode, 429);
    assert.equal(paused.json().error, "too_many_attempts");
    assert.equal(enterGate.mock.callCount(), 0);
  } finally {
    release();
    await activeAgain;
  }
  assert.equal(h.verify.mock.callCount(), 5);
  assert.equal(h.hash.mock.callCount(), 0);
});

test("successful sign-in rehashes a supported older hash without changing set time or generation", async (t) => {
  const h = await setup(t);
  const old = await createPasswordHasher({ params: oldCost }).hash(PASSWORD);
  const voter = await h.account(EMAIL, old);
  const before = await h.voters.getPasswordWithGeneration(voter.id);
  assert.ok(before);
  const previousSession = h.signer.sign(voter.id, before.sessionGeneration);
  h.advance(1000);
  const response = await h.signIn();
  assert.equal(response.statusCode, 200);
  const [session] = response.cookies;
  assert.ok(session);
  const after = await h.voters.getPasswordWithGeneration(voter.id);
  assert.ok(after);
  assert.notEqual(after.hash, old);
  assert.equal(h.hasher.needsRehash(after.hash), false);
  assert.equal(await h.hasher.verify(PASSWORD, after.hash), true);
  assert.deepEqual(after.setAt, before.setAt);
  assert.equal(after.sessionGeneration, before.sessionGeneration);
  assert.equal((await h.me(session.value)).statusCode, 200);
  assert.equal((await h.me(previousSession)).statusCode, 200);
});

test("a password change during verification wins the rehash and revokes the issued session", async (t) => {
  const h = await setup(t);
  const old = await createPasswordHasher({ params: oldCost }).hash(PASSWORD);
  const voter = await h.account(EMAIL, old);
  const nextHash = await h.hasher.hash("another strong password");
  h.duringVerify(async () => {
    assert.equal(
      await h.voters.upsertPassword(voter.id, {
        hash: nextHash,
        setAt: h.clock(),
      }),
      3,
    );
  });
  const response = await h.signIn();
  assert.equal(response.statusCode, 200);
  const session = response.cookies[0];
  assert.ok(session);
  assert.equal(h.signer.verify(session.value)?.generation, 2);
  assert.equal((await h.me(session.value)).statusCode, 401);
  assert.equal((await h.voters.getPassword(voter.id))?.hash, nextHash);
});

test("sign-out everywhere during verification revokes the issued session even when rehash succeeds", async (t) => {
  const h = await setup(t);
  const old = await createPasswordHasher({ params: oldCost }).hash(PASSWORD);
  const voter = await h.account(EMAIL, old);
  h.duringVerify(async () => {
    const signedOut = await h.voters.advanceSessionGeneration(voter.id);
    assert.equal(signedOut?.sessionGeneration, 3);
    assert.equal((await h.voters.getPassword(voter.id))?.hash, old);
  });

  const response = await h.signIn();
  assert.equal(response.statusCode, 200);
  const [session] = response.cookies;
  assert.ok(session);
  assert.equal(h.signer.verify(session.value)?.generation, 2);
  assert.equal((await h.me(session.value)).statusCode, 401);
  const current = await h.voters.getPasswordWithGeneration(voter.id);
  assert.ok(current);
  assert.equal(current.sessionGeneration, 3);
  assert.equal(h.hasher.needsRehash(current.hash), false);
  assert.equal(await h.hasher.verify(PASSWORD, current.hash), true);
});

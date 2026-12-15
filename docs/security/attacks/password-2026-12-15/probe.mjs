// Security audit 2026-12-15 (#902): adversarial probe of Pulse password
// sign-in, driven through the production wiring (`buildServer` from
// apps/pulse/src/main.ts) against a real PostgreSQL, with the real scrypt cost.
//
// Run with ./run.sh (it builds nothing; build apps/pulse first). This file
// prints one line per check to stderr ("PASS ..." / "FAIL ..." / "INFO ...");
// the served logger writes to stdout, which run.sh captures and scans for the
// canary password, scrypt strings and the probe's addresses.
//
// All secrets here are throwaway test values made up for this probe.
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const dist = process.argv[2];
const databaseUrl = process.env.PULSE_DATABASE_URL;
// The probe creates a schema (audit_xxxx) and leaves it behind. It must
// never be pointed at a real database, so it refuses to run unless told the
// database is disposable.
if (process.env.PULSE_AUDIT_DISPOSABLE_DB !== "1") {
  console.error(
    "refusing to run: set PULSE_AUDIT_DISPOSABLE_DB=1 to confirm PULSE_DATABASE_URL points at a disposable PostgreSQL",
  );
  process.exit(2);
}
if (!dist || !databaseUrl) {
  console.error(
    "usage: PULSE_AUDIT_DISPOSABLE_DB=1 PULSE_DATABASE_URL=... node probe.mjs <apps/pulse/dist>",
  );
  process.exit(2);
}
const load = (p) => import(pathToFileURL(`${dist}/${p}`).href);
const { buildServer } = await load("src/main.js");
const { SessionSigner, cookieNames } = await load("src/http/session.js");
const { createPool } = await load("src/db/pool.js");

const ORIGIN = "https://pulse.test";
const SECRET = "probe-session-secret-" + randomBytes(16).toString("hex");
const CONFIRMATION_KEY =
  "probe-confirmation-key-" + randomBytes(16).toString("hex");
const OWNER = "owner@probe.test";
const CANARY = "Canary-Pw-7731-zeta"; // the password under test
const CANARY2 = "Second-Canary-4402-kappa";
const SCHEMA = "audit_" + randomBytes(4).toString("hex");
const names = cookieNames(true);

let failures = 0;
const check = (ok, what) => {
  if (!ok) failures += 1;
  console.error(`${ok ? "PASS" : "FAIL"} ${what}`);
};
const info = (what) => console.error(`INFO ${what}`);

const mail = [];
const mailer = {
  async sendClaimLink(to, link, kind) {
    mail.push({ to, link, kind: kind ?? "link" });
  },
  async sendAccountNotice(to, subject, body) {
    mail.push({ to, subject, body, kind: "notice" });
  },
  async sendProofOfAction() {},
};
let claimNow = Date.now();
const clock = () => new Date(claimNow);

{
  const pool = createPool({ connectionString: databaseUrl });
  await pool.query(`create schema ${SCHEMA}`);
  await pool.end();
}

async function serve(passwordSignIn) {
  const { app } = await buildServer(
    {
      secret: SECRET,
      confirmationKey: CONFIRMATION_KEY,
      databaseUrl,
      schema: SCHEMA,
      webOrigin: ORIGIN,
      mailer,
      ownerEmail: OWNER,
      passwordSignIn,
      trustedProxyHops: 1,
    },
    { clock, log: () => {} },
  );
  return app;
}

// Client addresses come only from the documentation ranges (RFC 5737):
// 198.51.100.0/24, then 203.0.113.0/24. Each request gets an unused one, so
// no per-IP limit trips by accident. 203.0.113.77 is kept for the per-IP
// limit check below.
const PER_IP_CHECK = "203.0.113.77";
const IP_POOL = [
  ...Array.from({ length: 254 }, (_, i) => `198.51.100.${i + 1}`),
  ...Array.from({ length: 254 }, (_, i) => `203.0.113.${i + 1}`),
].filter((ip) => ip !== PER_IP_CHECK);
let ipCounter = 0;
const freshIp = () => {
  const ip = IP_POOL[ipCounter];
  if (ip === undefined)
    throw new Error("probe ran out of documentation-range client addresses");
  ipCounter += 1;
  return ip;
};

function client(app) {
  return async (
    method,
    url,
    { body, cookies, origin = ORIGIN, ip, type } = {},
  ) => {
    const headers = { "x-forwarded-for": ip ?? freshIp() };
    if (origin !== null) headers.origin = origin;
    let payload;
    if (body !== undefined) {
      payload = typeof body === "string" ? body : JSON.stringify(body);
      headers["content-type"] = type ?? "application/json";
    }
    const response = await app.inject({
      method,
      url,
      headers,
      remoteAddress: "10.0.0.1",
      ...(payload === undefined ? {} : { payload }),
      ...(cookies ? { cookies } : {}),
    });
    return response;
  };
}

const cookie = (response, name) =>
  response.cookies.find((c) => c.name === name)?.value;
const tokenOf = (link) => new URL(link).searchParams.get("token");
const lastMailTo = (to) => [...mail].reverse().find((m) => m.to === to);
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const leaks = (text) =>
  text.includes(CANARY) || text.includes(CANARY2) || text.includes("$scrypt$");

const app = await serve(true);
const call = client(app);

// --- Sign-up and confirmation ----------------------------------------------
async function signUp(email, password, ip) {
  const r = await call("POST", "/api/sign-up", {
    body: { email, password },
    ip,
  });
  return { r, signup: cookie(r, names.signup) };
}
async function confirm(email, signupCookie) {
  const link = lastMailTo(email).link;
  const token = tokenOf(link);
  const r = await call("POST", "/api/sign-in/redeem", {
    body: { token },
    cookies: signupCookie ? { [names.signup]: signupCookie } : undefined,
  });
  return { r, token, session: cookie(r, names.session) };
}
async function linkSignIn(email, extra = {}) {
  const r = await call("POST", "/api/sign-in", { body: { email, ...extra } });
  const link = lastMailTo(email).link;
  const red = await call("POST", "/api/sign-in/redeem", {
    body: { token: tokenOf(link) },
  });
  return { request: r, link, session: cookie(red, names.session), redeem: red };
}
async function passwordSignIn(email, password, ip) {
  const t0 = performance.now();
  const r = await call("POST", "/api/sign-in/password", {
    body: { email, password },
    ip,
  });
  return { r, ms: performance.now() - t0, session: cookie(r, names.session) };
}
const me = (session) =>
  call("GET", "/api/me", { cookies: { [names.session]: session } });

const VICTIM = "victim@probe.test";
{
  const { r, signup } = await signUp(VICTIM, CANARY);
  check(
    r.statusCode === 200 && signup,
    "sign-up answers 200 and sets the signup cookie",
  );
  check(!leaks(r.body), "sign-up response carries no password or hash");
  const m = lastMailTo(VICTIM);
  check(
    m.kind === "new" && !leaks(m.link),
    "confirm mail is 'new' and the link holds no password",
  );
  // Another browser: refused, claim not spent.
  const wrong = await confirm(VICTIM, randomBytes(32).toString("base64url"));
  check(
    wrong.r.statusCode === 409,
    "confirm from another browser is 409 open_on_signup_device",
  );
  const none = await confirm(VICTIM, undefined);
  check(none.r.statusCode === 409, "confirm with no signup cookie is 409");
  const ok = await confirm(VICTIM, signup);
  check(
    ok.r.statusCode === 200 && JSON.parse(ok.r.body).password === "saved",
    "confirm in the signing-up browser saves the password",
  );
  check(!leaks(ok.r.body), "confirm response carries no password or hash");
  const again = await call("POST", "/api/sign-in/redeem", {
    body: { token: ok.token },
    cookies: { [names.signup]: signup },
  });
  check(
    again.statusCode === 410,
    "the confirm link is single use (410 on reuse)",
  );
  const meBody = await me(ok.session);
  check(
    meBody.statusCode === 200 &&
      JSON.parse(meBody.body).hasPassword === true &&
      !leaks(meBody.body),
    "/api/me says hasPassword and nothing more",
  );
}

// Expiry of a sign-up link (claim clock advanced 16 minutes).
{
  const email = "late@probe.test";
  const { signup } = await signUp(email, CANARY2);
  claimNow += 16 * 60 * 1000;
  const late = await confirm(email, signup);
  check(
    late.r.statusCode === 410 && JSON.parse(late.r.body).error === "expired",
    "a confirm link is refused after 15 minutes",
  );
  claimNow = Date.now();
}

// --- Enumeration: password sign-in -------------------------------------------
// known[N] gets no attempts here: the throttle check below uses it.
// Each sample uses its own address so the per-address throttle never trips.
const N = 9;
const known = [];
for (let i = 0; i < N + 1; i++) {
  const email = `known${i}@probe.test`;
  const { signup } = await signUp(email, CANARY2);
  await confirm(email, signup);
  known.push(email);
}
const linkOnly = [];
for (let i = 0; i < N; i++) {
  const email = `linkonly${i}@probe.test`;
  await linkSignIn(email);
  linkOnly.push(email);
}
await linkSignIn(OWNER);
const samples = { unknown: [], wrong: [], linkOnly: [], pending: [] };
const bodies = new Set();
const headerShapes = new Set();
const record = (kind, res) => {
  samples[kind].push(res.ms);
  bodies.add(`${res.r.statusCode} ${res.r.body}`);
  const h = { ...res.r.headers };
  delete h.date;
  delete h["content-length"];
  delete h["x-ratelimit-remaining"];
  delete h["x-ratelimit-reset"];
  headerShapes.add(
    JSON.stringify(Object.keys(h).sort()) +
      (res.r.cookies.length ? " cookie" : ""),
  );
};
for (let i = 0; i < N; i++) {
  record(
    "unknown",
    await passwordSignIn(`nobody${i}@probe.test`, CANARY2 + "x"),
  );
  record("wrong", await passwordSignIn(known[i], CANARY2 + "x"));
  record("linkOnly", await passwordSignIn(linkOnly[i], CANARY2 + "x"));
  const pend = `pending${i}@probe.test`;
  await signUp(pend, CANARY2);
  record("pending", await passwordSignIn(pend, CANARY2));
}
const owner = await passwordSignIn(OWNER, CANARY2);
bodies.add(`${owner.r.statusCode} ${owner.r.body}`);
check(
  bodies.size === 1,
  `every refused password sign-in has one status and body (${[...bodies].join(" | ").slice(0, 160)})`,
);
check(
  headerShapes.size === 1,
  `every refused password sign-in has the same header names and no cookie (${headerShapes.size} shapes)`,
);
info(
  "median ms per 401 path: " +
    Object.entries(samples)
      .map(([k, v]) => `${k}=${median(v).toFixed(1)}`)
      .join(" ") +
    ` owner=${owner.ms.toFixed(1)}`,
);
{
  const medians = Object.values(samples).map(median);
  const spread = Math.max(...medians) / Math.min(...medians);
  check(
    spread < 1.25,
    `401 path medians within 25% of each other (ratio ${spread.toFixed(2)})`,
  );
}

// --- Enumeration: sign-up and reset ------------------------------------------
{
  const existing = await signUp(known[0], "Another-Fine-Phrase-88");
  const fresh = await signUp("brandnew@probe.test", "Another-Fine-Phrase-88");
  check(
    existing.r.statusCode === fresh.r.statusCode &&
      existing.r.body === fresh.r.body,
    "sign-up answers an existing and a new address alike",
  );
  check(
    Boolean(existing.signup) === Boolean(fresh.signup),
    "sign-up sets the signup cookie for both",
  );
  check(
    lastMailTo(known[0]).kind === "existing" &&
      lastMailTo("brandnew@probe.test").kind === "new",
    "only the mail itself differs (existing / new)",
  );
  const r1 = await call("POST", "/api/sign-in", {
    body: { email: known[1], intent: "reset" },
  });
  const r2 = await call("POST", "/api/sign-in", {
    body: { email: "nobody-reset@probe.test", intent: "reset" },
  });
  const r3 = await call("POST", "/api/sign-in", {
    body: { email: OWNER, intent: "reset" },
  });
  check(
    r1.body === r2.body && r2.body === r3.body && r1.statusCode === 200,
    "reset answers alike for account, no account and owner",
  );
  check(
    lastMailTo(known[1]).kind === "reset" &&
      new URL(lastMailTo(known[1]).link).searchParams.get("then") ===
        "password",
    "reset mail carries the then=password hint",
  );
  check(
    lastMailTo(OWNER).kind !== "reset",
    "the owner's reset mail is the ordinary link",
  );
}

// --- Throttle ------------------------------------------------------------------
{
  const target = known[N]; // no earlier attempts
  const statuses = [];
  for (let i = 0; i < 6; i++)
    statuses.push(
      (await passwordSignIn(target, "wrong-" + i + "-pass")).r.statusCode,
    );
  check(
    statuses.slice(0, 5).every((s) => s === 401) && statuses[5] === 429,
    `per-address pause after 5 tries (${statuses})`,
  );
  const variant = await passwordSignIn(target.toUpperCase(), CANARY2);
  check(
    variant.r.statusCode === 429,
    "an upper-case variant of the address shares the pause, even with the right password",
  );
  const spaced = await passwordSignIn(`  ${target} `, CANARY2);
  check(spaced.r.statusCode === 429, "a padded variant shares the pause");
  const unknownStatuses = [];
  for (let i = 0; i < 6; i++)
    unknownStatuses.push(
      (await passwordSignIn("ghost@probe.test", "wrong-" + i + "-pass")).r
        .statusCode,
    );
  check(
    JSON.stringify(unknownStatuses) === JSON.stringify(statuses),
    "an unknown address pauses exactly the same way",
  );
  const fallback = await call("POST", "/api/sign-in", {
    body: { email: target, intent: "reset" },
  });
  check(
    fallback.statusCode === 200,
    "the fallback link still sends while password sign-in is paused",
  );
  // Per-IP limit: 20 per 15 minutes from one client address.
  const ip = PER_IP_CHECK;
  const ipStatuses = [];
  for (let i = 0; i < 21; i++)
    ipStatuses.push(
      (await passwordSignIn(`spray${i}@probe.test`, "Wrong-pass-1234", ip)).r
        .statusCode,
    );
  check(
    ipStatuses[19] === 401 && ipStatuses[20] === 429,
    `per-IP limit at 20 (last two: ${ipStatuses.slice(19)})`,
  );
}

// --- Sessions die on set / change / remove / reset ------------------------------
{
  const email = known[3];
  const a = await passwordSignIn(email, CANARY2);
  const b = await passwordSignIn(email, CANARY2);
  check(
    a.r.statusCode === 200 && b.r.statusCode === 200,
    "two password sessions",
  );
  const signer = new SessionSigner(SECRET);
  const before = signer.verify(b.session);
  const change = await call("POST", "/api/me/password", {
    body: { password: CANARY },
    cookies: { [names.session]: b.session },
  });
  check(
    change.statusCode === 200 && !leaks(change.body),
    "change answers 200 without echoing the password",
  );
  const reissued = cookie(change, names.session);
  const after = signer.verify(reissued);
  check(
    (await me(a.session)).statusCode === 401,
    "the other session ends on change",
  );
  check(
    (await me(b.session)).statusCode === 401,
    "this session's old cookie ends on change",
  );
  check(
    (await me(reissued)).statusCode === 200,
    "this session's re-issued cookie works",
  );
  check(
    after.issuedAt.getTime() === before.issuedAt.getTime() &&
      after.expiresAt.getTime() === before.expiresAt.getTime(),
    "re-issued cookie keeps issue time and expiry",
  );
  check(
    mail.some(
      (m) =>
        m.to === email &&
        m.kind === "notice" &&
        /changed/.test(m.subject + m.body),
    ),
    "a change notice was mailed",
  );
  const old = await passwordSignIn(email, CANARY2);
  check(old.r.statusCode === 401, "the old password no longer signs in");
  const c = await passwordSignIn(email, CANARY);
  const remove = await call("POST", "/api/me/password/remove", {
    cookies: { [names.session]: c.session },
  });
  check(
    remove.statusCode === 200 && (await me(reissued)).statusCode === 401,
    "remove ends other sessions",
  );
  // Reset: link sign-in, then set; a stale attacker session dies.
  const attacker = await linkSignIn(email);
  const reset = await linkSignIn(email, { intent: "reset" });
  const set = await call("POST", "/api/me/password", {
    body: { password: "Brand-New-Choice-5150" },
    cookies: { [names.session]: reset.session },
  });
  check(
    set.statusCode === 200 && (await me(attacker.session)).statusCode === 401,
    "set after a reset link ends every other session",
  );
}

// --- Recent sign-in ---------------------------------------------------------------
{
  const email = known[4];
  const fresh = await passwordSignIn(email, CANARY2);
  const signer = new SessionSigner(SECRET);
  const claims = signer.verify(fresh.session);
  const issuedAt = new Date(Date.now() - 11 * 60 * 1000);
  const stale = signer.sign(claims.voterId, claims.generation, {
    issuedAt,
    expiresAt: new Date(issuedAt.getTime() + 30 * 24 * 3600 * 1000),
  });
  const set = await call("POST", "/api/me/password", {
    body: { password: "Brand-New-Choice-5150" },
    cookies: { [names.session]: stale },
  });
  const rem = await call("POST", "/api/me/password/remove", {
    cookies: { [names.session]: stale },
  });
  check(
    set.statusCode === 403 && JSON.parse(set.body).error === "reauth_required",
    "set refuses a session older than 10 minutes",
  );
  check(
    rem.statusCode === 403 && JSON.parse(rem.body).error === "reauth_required",
    "remove refuses a session older than 10 minutes",
  );
}

// --- Owner (decision 12) -------------------------------------------------------
{
  const o = await linkSignIn(OWNER);
  const set = await call("POST", "/api/me/password", {
    body: { password: "Keys-To-Kingdom-99" },
    cookies: { [names.session]: o.session },
  });
  check(
    set.statusCode === 403 &&
      JSON.parse(set.body).error === "owner_no_password",
    "the owner cannot set a password",
  );
  const { signup } = await signUp(OWNER, "Keys-To-Kingdom-99");
  const conf = await confirm(OWNER, signup);
  check(
    conf.r.statusCode === 200 && JSON.parse(conf.r.body).password === "owner",
    "an owner sign-up confirms as 'owner'",
  );
  check(
    JSON.parse((await me(conf.session)).body).hasPassword === false,
    "and stores no password",
  );
  const pw = await passwordSignIn(OWNER, "Keys-To-Kingdom-99");
  check(pw.r.statusCode === 401, "the owner cannot sign in with that password");
}

// --- CSRF / origin ---------------------------------------------------------------
{
  const s = (await passwordSignIn(known[5], CANARY2)).session;
  for (const [url, body] of [
    [
      "/api/sign-up",
      { email: "csrf@probe.test", password: "Phrase-Zero-0001" },
    ],
    ["/api/sign-in/password", { email: known[5], password: CANARY2 }],
    ["/api/me/password", { password: "Phrase-Zero-0001" }],
    ["/api/me/password/remove", undefined],
    ["/api/sign-in/redeem", { token: "x" }],
  ]) {
    const foreign = await call("POST", url, {
      body,
      origin: "https://evil.test",
      cookies: { [names.session]: s },
    });
    const missing = await call("POST", url, {
      body,
      origin: null,
      cookies: { [names.session]: s },
    });
    check(
      foreign.statusCode === 403 && missing.statusCode === 403,
      `${url} refuses a foreign or missing Origin`,
    );
  }
  check(
    JSON.parse((await me(s)).body).hasPassword === true,
    "no cross-origin request changed the password",
  );
  const textPlain = await call("POST", "/api/sign-in/password", {
    body: JSON.stringify({ email: known[5], password: CANARY2 }),
    type: "text/plain",
  });
  check(
    textPlain.statusCode === 400,
    "a text/plain body is refused before parsing",
  );
}

// --- Inputs that end up in error paths (log scan happens in run.sh) -------------
{
  const broken = `{"email":"${VICTIM}","password":"${CANARY}"`;
  for (const url of [
    "/api/sign-in/password",
    "/api/sign-up",
    "/api/me/password",
  ]) {
    const r = await call("POST", url, { body: broken });
    check(
      r.statusCode === 400 && !leaks(r.body),
      `${url}: malformed JSON is a plain 400 that does not echo the body`,
    );
  }
  const huge = CANARY + "a".repeat(900_000);
  const t0 = performance.now();
  const r = await call("POST", "/api/sign-in/password", {
    body: { email: "huge@probe.test", password: huge },
  });
  info(
    `900 KB password: ${r.statusCode} in ${(performance.now() - t0).toFixed(0)} ms`,
  );
  check(r.statusCode === 401, "an oversized password is the ordinary 401");
  const su = await call("POST", "/api/sign-up", {
    body: { email: "huge@probe.test", password: huge },
  });
  check(
    su.statusCode === 422 && !leaks(su.body),
    "an oversized sign-up password is 422 too_long",
  );
}

await app.close();

// --- Switch off (decision 13) ------------------------------------------------------
{
  const off = await serve(false);
  const callOff = client(off);
  const providers = await callOff("GET", "/api/sign-in/providers");
  check(
    JSON.parse(providers.body).password === false,
    "providers says password: false",
  );
  for (const url of [
    "/api/sign-up",
    "/api/sign-in/password",
    "/api/me/password",
  ]) {
    const r = await callOff("POST", url, {
      body: { email: VICTIM, password: CANARY },
    });
    check(r.statusCode === 404, `${url} is 404 with the switch off`);
  }
  const email = known[6];
  const r = await callOff("POST", "/api/sign-in", { body: { email } });
  const red = await callOff("POST", "/api/sign-in/redeem", {
    body: { token: tokenOf(lastMailTo(email).link) },
  });
  const s = cookie(red, names.session);
  const meOff = await callOff("GET", "/api/me", {
    cookies: { [names.session]: s },
  });
  check(
    r.statusCode === 200 && JSON.parse(meOff.body).hasPassword === true,
    "hasPassword is still served with the switch off",
  );
  const rem = await callOff("POST", "/api/me/password/remove", {
    cookies: { [names.session]: s },
  });
  check(rem.statusCode === 200, "remove is still served with the switch off");
  await off.close();
}

console.error(`DONE failures=${failures} schema=${SCHEMA}`);
process.exit(failures === 0 ? 0 : 1);

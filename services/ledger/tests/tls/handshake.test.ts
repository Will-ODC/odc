// The internal port over real TLS on loopback with the published test set
// (ADR-0053 decisions 5, 6; API.md "Mutual TLS and admitted callers").
// No database: the ledger stub fails any append it is reached for, so a 403
// here also shows the caller check ran before the writer lock.
import assert from "node:assert/strict";
import { connect as netConnect } from "node:net";
import { test } from "node:test";
import { connect, type ConnectionOptions } from "node:tls";
import type { Ledger } from "../../src/ledger.js";
import type { ServerLogger } from "../../src/server/http.js";
import { buildInternalApp } from "../../src/server/internal.js";
import type { TlsConfig } from "../../src/tls/config.js";
import type { Event } from "../../src/chain/index.js";
import { TestChain, testKey } from "../chain/support/builders.js";
import { unhashed, serving } from "../server/harness.js";
import {
  REQ,
  call,
  certFingerprint,
  clientCert,
  mint,
  pem,
  testTls,
  type As,
} from "../support/mtls.js";

const REACHED = "ledger reached";
const ISSUE = "a".repeat(64);

function stubLedger(): Ledger {
  return {
    state: { genesis: null, issues: new Map() },
    notValid: null,
    appendRun: () => Promise.reject(new Error(REACHED)),
  } as unknown as Ledger;
}

type Refused = { reason: string; uri?: string };

interface Port {
  url: string;
  /** Every log line written so far, and the `tls` refusals among them. */
  log: () => string;
  refusals: () => Refused[];
}

async function withPort(
  fn: (p: Port) => Promise<void>,
  tls: TlsConfig = testTls(),
): Promise<void> {
  const lines: string[] = [];
  const logger: ServerLogger = {
    level: "info",
    stream: { write: (l: string) => lines.push(l) },
  };
  const app = buildInternalApp({ ledger: stubLedger(), tls, logger });
  await serving([app], async ([url]) => {
    await fn({
      url: url as string,
      log: () => lines.join(""),
      refusals: () =>
        lines.flatMap((l) => (JSON.parse(l) as { tls?: Refused }).tls ?? []),
    });
  });
}

/** Waits for the server's refusal log line, which may trail the client's error. */
async function refusedFor(p: Port, as: As): Promise<Refused> {
  const before = p.refusals().length;
  await assert.rejects(call(`${p.url}/missing`, { as }), String(as));
  for (let i = 0; i < 100 && p.refusals().length === before; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  const got = p.refusals().slice(before);
  assert.equal(got.length, 1, `${String(as)}: ${JSON.stringify(got)}`);
  return got[0] as Refused;
}

const append = (event: Event) => JSON.stringify({ event: unhashed(event) });
const JSON_TYPE = "application/json";
const post = (p: Port, path: string, body: string, as: As, type = JSON_TYPE) =>
  call(`${p.url}${path}`, {
    method: "POST",
    headers: { "content-type": type },
    body,
    as,
  });
const appendAs = (p: Port, e: Event, as: As) =>
  post(p, "/appends", append(e), as);

test("admitted_callers_connect_and_reach_routes", () =>
  withPort(async (p) => {
    for (const as of ["identity", "operator"]) {
      const res = await call(`${p.url}/missing`, { as });
      assert.equal(res.status, 404, as);
    }
    assert.deepEqual(p.refusals(), []);
  }));

test("each_negative_certificate_is_refused_at_the_handshake_for_its_reason", () =>
  withPort(async (p) => {
    const td = "wrong-trust-domain";
    const cases: [string | null, string, string?][] = [
      [null, "no_certificate"],
      ["wrong-ca", "untrusted"],
      ["expired", "expired"],
      ["wrong-usage", "wrong_usage"],
      ["no-uri-san", "no_uri_san"],
      ["two-uri-sans", "several_uri_sans"],
      [td, "wrong_trust_domain", "spiffe://odc-wrong/identity"],
      ["unadmitted-caller", "not_admitted", "spiffe://odc-test/tally"],
      ["ledger", "not_admitted", "spiffe://odc-test/ledger"],
      ["signer", "not_admitted", "spiffe://odc-test/signer"],
    ];
    for (const [as, reason, uri] of cases) {
      const want = uri === undefined ? { reason } : { reason, uri };
      assert.deepEqual(await refusedFor(p, as), want, String(as));
    }
    // Nothing refused reached HTTP, and no certificate material is logged.
    const log = p.log();
    assert.doesNotMatch(log, /incoming request|BEGIN|PRIVATE KEY/);
    for (const name of [...cases.map(([as]) => as ?? "ca"), "ca", "other-ca"]) {
      assert.ok(!log.includes(certFingerprint(name)), name);
    }
  }));

test("a_denied_certificate_is_refused_at_the_handshake", async () => {
  const id = certFingerprint("identity");
  const other = "0".repeat(64);
  await withPort(
    async (p) => {
      assert.deepEqual(await refusedFor(p, "identity"), { reason: "denied" });
      const op = await call(`${p.url}/missing`, { as: "operator" });
      assert.equal(op.status, 404);
    },
    testTls({ LEDGER_TLS_DENY: `${other},\n${id}` }),
  );
});

test("identity_may_send_only_v2_registrations_and_403_precedes_every_other_check", () =>
  withPort(async (p) => {
    const chain = new TestChain();
    const key = testKey(0x05);
    const refused = [
      chain.genesis(),
      chain.issue(),
      chain.participant(key), // v1
      chain.participant(key, { version: 3 }),
      chain.vote(ISSUE, 0, chain.genesis().ts),
    ];
    for (const e of refused) {
      // A stale seq and a failing ledger: 403 comes first.
      const res = await appendAs(p, { ...e, seq: 99 }, "identity");
      assert.equal(res.status, 403, `${e.type} v${e.version}`);
      assert.deepEqual(await res.json(), { error: "caller_not_allowed" });
    }
    // A malformed body is 400 before the caller is considered.
    assert.equal((await post(p, "/appends", "{}", "identity")).status, 400);
    // None of those reached the ledger.
    assert.doesNotMatch(p.log(), new RegExp(REACHED));
    // v2 passes the caller and type checks and reaches the (failing) ledger.
    const v2 = await appendAs(
      p,
      chain.participant(key, { version: 2 }),
      "identity",
    );
    assert.equal(v2.status, 500);
    assert.match(p.log(), new RegExp(REACHED));
    // The registration's pubkey is never logged.
    assert.doesNotMatch(p.log(), new RegExp(key.pk, "i"));
  }));

test("operator_may_not_send_registrations_or_ballots", () =>
  withPort(async (p) => {
    const chain = new TestChain();
    const key = testKey(0x05);
    for (const e of [
      chain.participant(key),
      chain.participant(key, { version: 2 }),
      chain.vote(ISSUE, 0, chain.genesis().ts),
    ]) {
      const res = await appendAs(p, e, "operator");
      assert.equal(res.status, 403, `${e.type} v${e.version}`);
      assert.deepEqual(await res.json(), { error: "caller_not_allowed" });
    }
    // Its own events pass the caller check and reach the (failing) ledger.
    const g = await appendAs(p, chain.genesis(), "operator");
    assert.equal(g.status, 500);
    assert.match(p.log(), new RegExp(REACHED));
  }));

test("identity_calling_close_is_403_before_the_body_is_read", () =>
  withPort(async (p) => {
    const path = `/issues/${ISSUE}/close`;
    for (const [body, type] of [
      [JSON.stringify({ ts: "x", sig: "y" }), "application/json"],
      ["x".repeat(2048), "application/json"], // over the 1024-byte limit
      ["<close/>", "application/xml"], // would be 415
    ] as const) {
      const res = await post(p, path, body, "identity", type);
      assert.equal(res.status, 403);
      assert.deepEqual(await res.json(), { error: "caller_not_allowed" });
    }
    // The operator gets the route's own checks (a bad body is 400).
    assert.equal((await post(p, path, "{}", "operator")).status, 400);
  }));

test("a_header_never_names_the_caller", () =>
  withPort(async (p) => {
    const res = await call(`${p.url}/issues/${ISSUE}/close`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-client-cert": "URI=spiffe://odc-test/operator",
        "x-odc-caller": "operator",
      },
      body: "{}",
      as: "identity",
    });
    assert.equal(res.status, 403);
  }));

test("a_client_certificate_with_no_extended_key_usage_is_refused", () =>
  withPort(async (p) => {
    // OpenSSL treats a leaf with no EKU extension as unrestricted; the ledger
    // requires clientAuth explicitly. Signed by the published test CA.
    const [cert, key] = mint(
      [
        `${REQ} -keyout n.key -out n.pem -subj /CN=noeku -days 30 \
-CA $Tca.cert.pem -CAkey $Tca.key.pem -addext basicConstraints=critical,CA:FALSE \
-addext subjectAltName=URI:spiffe://odc-test/identity`,
      ],
      ["n.pem", "n.key"],
    ) as [string, string];
    assert.deepEqual(await refusedFor(p, { cert, key }), {
      reason: "wrong_usage",
    });
  }));

/** A raw TLS connection to the port; resolves once it is closed. */
function tlsOpen(
  p: Port,
  extra: ConnectionOptions,
): Promise<{ reused?: boolean; session?: Buffer; error?: string }> {
  const { port } = new URL(p.url);
  return new Promise((resolve) => {
    let session: Buffer | undefined;
    let reused: boolean | undefined;
    const socket = connect({
      host: "127.0.0.1",
      port: Number(port),
      ca: pem("ca.cert.pem"),
      checkServerIdentity: () => undefined,
      ...clientCert("operator"),
      ...extra,
    });
    socket.on("secureConnect", () => {
      reused = socket.isSessionReused();
      socket.end(
        "GET /missing HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
      );
    });
    socket.on("session", (s: Buffer) => (session = s));
    socket.on("data", () => undefined);
    socket.on("error", (e: Error & { code?: string }) => {
      resolve({ error: e.code ?? e.message });
    });
    socket.on("close", () => {
      const out: { reused?: boolean; session?: Buffer } = {};
      if (reused !== undefined) out.reused = reused;
      if (session !== undefined) out.session = session;
      resolve(out);
    });
  });
}

test("a_session_is_never_resumed_so_every_connection_is_verified", () =>
  withPort(async (p) => {
    const first = await tlsOpen(p, {});
    assert.equal(first.error, undefined);
    // Whatever the client keeps, offering it back gets a full handshake.
    assert.ok(first.session !== undefined, "the client kept a session");
    const second = await tlsOpen(p, { session: first.session });
    assert.equal(second.error, undefined);
    assert.equal(second.reused, false);
  }));

test("only_tls_1_3_and_no_plaintext", () =>
  withPort(async (p) => {
    const old = await tlsOpen(p, { maxVersion: "TLSv1.2" });
    assert.notEqual(old.error, undefined);
    // Plain HTTP to the port gets no HTTP response.
    const { port } = new URL(p.url);
    const reply = await new Promise<string>((resolve) => {
      let got = "";
      const s = netConnect(Number(port), "127.0.0.1", () =>
        s.write("GET /missing HTTP/1.1\r\nHost: x\r\n\r\n"),
      );
      s.on("data", (c: Buffer) => (got += c.toString("latin1")));
      s.on("error", () => resolve(got));
      s.on("close", () => resolve(got));
    });
    assert.doesNotMatch(reply, /^HTTP\//);
  }));

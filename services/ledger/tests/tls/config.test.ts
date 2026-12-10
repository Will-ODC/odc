// The internal port's TLS configuration and start-up refusals (ADR-0053
// decisions 8 to 10; API.md "Internal port", "Configuration").
import assert from "node:assert/strict";
import { X509Certificate, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { ConfigError } from "../../src/config-error.js";
import { expiryWarning, tlsConfig } from "../../src/tls/config.js";
import { PUBLISHED_TEST_CA_FINGERPRINTS } from "../../src/tls/published.js";
import { REQ, certFingerprint, mint, pem, tlsEnv } from "../support/mtls.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2027-01-01T00:00:00Z");

/** Refused with a ConfigError naming `name`, echoing no PEM or key text. */
type Env = Record<string, string | undefined>;

function refuses(env: Env, name: RegExp, now = NOW): void {
  assert.throws(
    () => tlsConfig(env, now),
    (e: unknown) =>
      e instanceof ConfigError &&
      name.test(e.message) &&
      !/BEGIN|[0-9a-f]{64}/.test(e.message),
  );
}

const PROD_CA = `${REQ} -keyout ca.key -out ca.pem -subj /CN=prodCA \
-addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign`;
const prodLeaf = (eku: string) => `${REQ} -keyout l.key -out l.pem \
-subj /CN=ledger -days 3650 -CA ca.pem -CAkey ca.key \
-addext basicConstraints=critical,CA:FALSE -addext extendedKeyUsage=${eku} \
-addext subjectAltName=URI:spiffe://odc-prod/ledger`;

/**
 * A CA and a ledger certificate in trust domain odc-prod, made with openssl
 * for this test only (the published set is all odc-test by design), and an
 * instant inside both validity windows (they start at the wall clock).
 */
function prodSet(eku = "clientAuth,serverAuth") {
  const [ca, cert, key] = mint(
    [`${PROD_CA} -days 3650`, prodLeaf(eku)],
    ["ca.pem", "l.pem", "l.key"],
  ) as [string, string, string];
  const at = Date.parse(new X509Certificate(cert).validFrom) + DAY;
  const env = (over: Env = {}) =>
    tlsEnv({
      LEDGER_TLS_CERT: cert,
      LEDGER_TLS_KEY: key,
      LEDGER_TLS_CA: ca,
      ODC_ALLOW_TEST_CERTS: undefined,
      ...over,
    });
  return { ca, env, at };
}

test("every_published_test_ca_fingerprint_is_in_the_compiled_constants", () => {
  // Subset, not equality: the constants are append-only (decision 9).
  const committed = pem("fingerprints.txt").split("\n").filter(Boolean);
  for (const f of committed) {
    assert.ok(PUBLISHED_TEST_CA_FINGERPRINTS.includes(f), f);
  }
  // And the committed CA files themselves, whatever fingerprints.txt says.
  for (const ca of ["ca", "other-ca"]) {
    assert.ok(PUBLISHED_TEST_CA_FINGERPRINTS.includes(certFingerprint(ca)), ca);
  }
});

test("the_test_set_with_the_flag_starts_and_warns", () => {
  const c = tlsConfig(tlsEnv(), NOW);
  assert.equal(c.trustDomain, "odc-test");
  assert.equal(c.warnings.length, 1);
  assert.match(c.warnings[0] as string, /ODC_ALLOW_TEST_CERTS=1/);
});

test("the_test_set_without_the_flag_refuses_to_start", () => {
  const flag = (v?: string) => tlsEnv({ ODC_ALLOW_TEST_CERTS: v });
  for (const v of [undefined, ""]) refuses(flag(v), /is not 1$/);
  for (const v of ["0", "true", " 1"])
    refuses(flag(v), /^ODC_ALLOW_TEST_CERTS must be/);
});

test("outside_odc_test_a_published_ca_or_the_flag_refuses_to_start", () => {
  const { ca, env, at } = prodSet();
  const ok = tlsConfig(env(), at);
  assert.equal(ok.trustDomain, "odc-prod");
  assert.deepEqual(ok.warnings, []);
  // A published CA in the bundle, either one, whatever the flag says.
  for (const testCa of ["ca.cert.pem", "other-ca.cert.pem"]) {
    for (const flag of [undefined, "1"]) {
      const over = {
        LEDGER_TLS_CA: ca + pem(testCa),
        ODC_ALLOW_TEST_CERTS: flag,
      };
      refuses(env(over), /LEDGER_TLS_CA holds a published test CA/, at);
    }
  }
  refuses(
    env({ ODC_ALLOW_TEST_CERTS: "1" }),
    /ODC_ALLOW_TEST_CERTS is set/,
    at,
  );
});

test("only_certificate_pem_blocks_are_accepted_and_only_they_are_served", () => {
  const { ca, env, at } = prodSet();
  // A published test CA in -trustout form: Node would load it as a trust
  // anchor, so it must refuse start rather than slip past decision 9.
  const [trusted] = mint(
    ["x509 -in $Tca.cert.pem -trustout -out t.pem"],
    ["t.pem"],
  ) as [string];
  assert.match(trusted, /BEGIN TRUSTED CERTIFICATE/);
  const other = /holds something other than CERTIFICATE PEM blocks/;
  refuses(env({ LEDGER_TLS_CA: ca + trusted }), other, at);
  refuses(env({ LEDGER_TLS_CA: `${ca}stray text\n` }), other, at);
  refuses(env({ LEDGER_TLS_CA: ca + pem("ca.key.pem") }), other, at);
  refuses(
    tlsEnv({ LEDGER_TLS_CERT: pem("ledger.cert.pem") + trusted }),
    /^LEDGER_TLS_CERT holds something/,
  );
  // What reaches the TLS server is the re-serialised, checked certificates.
  const c = tlsConfig(env({ LEDGER_TLS_CA: `\n\n${ca}\n` }), at);
  assert.equal(c.ca, new X509Certificate(ca).toString());
});

test("an_expired_ca_in_the_bundle_or_an_own_cert_without_server_auth_refuses", () => {
  const { ca, env, at } = prodSet();
  const [short] = mint([`${PROD_CA} -days 1`], ["ca.pem"]) as [string];
  const expired = /LEDGER_TLS_CA holds a certificate that is expired/;
  refuses(env({ LEDGER_TLS_CA: ca + short }), expired, at + 2 * DAY);
  const clientOnly = prodSet("clientAuth");
  refuses(clientOnly.env(), /lacks the serverAuth/, clientOnly.at);
});

test("each_tls_variable_is_required_and_never_echoed", () => {
  for (const name of ["CERT", "KEY", "CA", "DENY"].map(
    (v) => `LEDGER_TLS_${v}`,
  )) {
    refuses(tlsEnv({ [name]: undefined }), new RegExp(`^${name} is unset$`));
  }
  refuses(tlsEnv({ LEDGER_TLS_CERT: "not pem" }), /^LEDGER_TLS_CERT holds no/);
  refuses(tlsEnv({ LEDGER_TLS_KEY: "not pem" }), /^LEDGER_TLS_KEY is not/);
  refuses(tlsEnv({ LEDGER_TLS_CA: "" }), /^LEDGER_TLS_CA holds no/);
});

test("the_own_certificate_must_be_the_ledgers_with_its_p256_key_under_the_ca", () => {
  // Another service's certificate, or one with no single URI SAN.
  for (const name of ["identity", "two-uri-sans", "no-uri-san"]) {
    refuses(
      tlsEnv({
        LEDGER_TLS_CERT: pem(`${name}.cert.pem`),
        LEDGER_TLS_KEY: pem(`${name}.key.pem`),
      }),
      /^LEDGER_TLS_CERT must carry exactly one URI SAN/,
    );
  }
  refuses(tlsEnv({ LEDGER_TLS_KEY: pem("signer.key.pem") }), /does not match/);
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const rsaPem = rsa.privateKey.export({ type: "pkcs8", format: "pem" });
  refuses(tlsEnv({ LEDGER_TLS_KEY: String(rsaPem) }), /ECDSA P-256 key$/);
  refuses(tlsEnv({ LEDGER_TLS_CA: pem("other-ca.cert.pem") }), /not chain/);
  refuses(tlsEnv({ LEDGER_TLS_CA: pem("identity.cert.pem") }), /not a CA/);
});

test("an_expired_or_not_yet_valid_own_certificate_refuses_to_start", () => {
  const notAfter = Date.parse("2036-12-31T23:59:59Z");
  for (const at of [notAfter + 1000, Date.parse("2019-12-31T23:59:59Z")]) {
    assert.throws(() => tlsConfig(tlsEnv(), at), /expired or not yet valid/);
  }
  assert.equal(tlsConfig(tlsEnv(), notAfter).notAfterMs, notAfter);
});

test("the_expiry_warning_starts_21_days_before_expiry", () => {
  const end = Date.parse("2036-12-31T23:59:59Z");
  assert.equal(expiryWarning(end, end - 21 * DAY - 1), null);
  assert.match(expiryWarning(end, end - 21 * DAY) ?? "", /expires in 21 day/);
  assert.match(expiryWarning(end, end - 1000) ?? "", /expires in 0 day/);
});

test("the_deny_list_takes_commas_or_newlines_and_may_be_empty", () => {
  const a = certFingerprint("identity");
  const b = certFingerprint("operator");
  const deny = (raw: string) => [
    ...tlsConfig(tlsEnv({ LEDGER_TLS_DENY: raw }), NOW).deny,
  ];
  for (const raw of [
    `${a},${b}`,
    `${a}\n${b}\n`,
    ` ${a} ,\r\n${b}`,
    `${a},,${b},`,
  ]) {
    assert.deepEqual(deny(raw), [a, b], raw);
  }
  for (const raw of ["", " ", "\n"]) assert.deepEqual(deny(raw), []);
});

test("a_malformed_deny_list_entry_refuses_to_start", () => {
  const a = certFingerprint("identity");
  for (const bad of [
    a.toUpperCase(),
    a.slice(1),
    `${a}0`,
    a.replace(/^../, "zz"),
    a.match(/../g)?.join(":") ?? "",
    `${a};${certFingerprint("operator")}`,
  ]) {
    refuses(tlsEnv({ LEDGER_TLS_DENY: bad }), /^LEDGER_TLS_DENY has an entry/);
  }
});

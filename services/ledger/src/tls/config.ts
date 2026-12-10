import { X509Certificate, createPrivateKey, type KeyObject } from "node:crypto";
import { ConfigError } from "../config-error.js";
import { TEST_TRUST_DOMAIN, fingerprint, serviceId } from "./identity.js";
import { PUBLISHED_TEST_CA_FINGERPRINTS } from "./published.js";

/**
 * The internal port's mutual-TLS configuration (ADR-0053 decisions 8 to 10),
 * from LEDGER_TLS_CERT, LEDGER_TLS_KEY, LEDGER_TLS_CA, LEDGER_TLS_DENY (PEM
 * text, all required) and ODC_ALLOW_TEST_CERTS. Every refusal names the
 * variable and never echoes its value.
 */
type Env = Readonly<Record<string, string | undefined>>;

export interface TlsConfig {
  /**
   * PEM text. `cert` and `ca` are re-serialised from the certificates checked
   * here, so the runtime trust store is exactly what was validated.
   */
  cert: string;
  key: string;
  ca: string;
  /** Revoked certificate fingerprints (64 lowercase hex). */
  deny: ReadonlySet<string>;
  /** The trust domain of the ledger's own certificate. */
  trustDomain: string;
  /** The ledger's own certificate's expiry, ms since the epoch. */
  notAfterMs: number;
  /** Warnings to log once at start (the test-certificate flag). */
  warnings: readonly string[];
}

export const EXPIRY_WARNING_MS = 21 * 24 * 60 * 60 * 1000;

const CERT_BLOCK =
  /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;
/** Extended key usages (OIDs). */
export const CLIENT_AUTH = "1.3.6.1.5.5.7.3.2";
export const SERVER_AUTH = "1.3.6.1.5.5.7.3.1";
const HEX64 = /^[0-9a-f]{64}$/;

/** Refuses start with `message`, which names a variable and no value. */
function check(ok: boolean, message: string): asserts ok {
  if (!ok) throw new ConfigError(message);
}

function required(env: Env, name: string): string {
  const raw = env[name];
  check(raw !== undefined, `${name} is unset`);
  return raw;
}

/**
 * The certificates in `pem`, which must hold only `CERTIFICATE` blocks and
 * whitespace. Anything else (a `TRUSTED CERTIFICATE` block, which Node would
 * still load as a trust anchor, a key, stray text) refuses start.
 */
function certs(pem: string, name: string): X509Certificate[] {
  const blocks = pem.match(CERT_BLOCK) ?? [];
  check(blocks.length > 0, `${name} holds no PEM certificate`);
  check(
    pem.replace(CERT_BLOCK, "").trim() === "",
    `${name} holds something other than CERTIFICATE PEM blocks`,
  );
  try {
    return blocks.map((b) => new X509Certificate(b));
  } catch {
    throw new ConfigError(`${name} holds a certificate that does not parse`);
  }
}

function denyList(raw: string): Set<string> {
  const entries = raw.split(/[,\n]/).map((e) => e.trim());
  const deny = new Set(entries.filter((e) => e !== ""));
  for (const e of deny) {
    check(
      HEX64.test(e),
      "LEDGER_TLS_DENY has an entry that is not 64 lowercase hex characters",
    );
  }
  return deny;
}

function privateKey(pem: string): KeyObject {
  try {
    return createPrivateKey(pem);
  } catch {
    throw new ConfigError("LEDGER_TLS_KEY is not a PEM private key");
  }
}

export function tlsConfig(env: Env, now: number = Date.now()): TlsConfig {
  const cert = required(env, "LEDGER_TLS_CERT");
  const keyPem = required(env, "LEDGER_TLS_KEY");
  const ca = required(env, "LEDGER_TLS_CA");
  const deny = denyList(required(env, "LEDGER_TLS_DENY"));
  const flag = env["ODC_ALLOW_TEST_CERTS"] ?? "";
  check(
    flag === "" || flag === "1",
    "ODC_ALLOW_TEST_CERTS must be unset, empty or 1",
  );

  const chain = certs(cert, "LEDGER_TLS_CERT");
  const own = chain[0] as X509Certificate;
  const id = serviceId(own);
  check(
    id.ok && id.id.service === "ledger",
    "LEDGER_TLS_CERT must carry exactly one URI SAN, spiffe://<trust domain>/ledger",
  );
  const key = privateKey(keyPem);
  check(
    key.asymmetricKeyType === "ec" &&
      key.asymmetricKeyDetails?.namedCurve === "prime256v1",
    "LEDGER_TLS_KEY must be an ECDSA P-256 key",
  );
  check(
    own.checkPrivateKey(key),
    "LEDGER_TLS_KEY does not match LEDGER_TLS_CERT",
  );
  check(
    own.keyUsage?.includes(SERVER_AUTH) === true,
    "LEDGER_TLS_CERT lacks the serverAuth extended key usage",
  );
  const notAfterMs = Date.parse(own.validTo);
  check(validAt(own, now), "LEDGER_TLS_CERT is expired or not yet valid");
  const cas = certs(ca, "LEDGER_TLS_CA");
  check(
    cas.every((c) => c.ca),
    "LEDGER_TLS_CA holds a certificate that is not a CA",
  );
  check(
    cas.every((c) => validAt(c, now)),
    "LEDGER_TLS_CA holds a certificate that is expired or not yet valid",
  );
  check(
    cas.some((c) => own.checkIssued(c) && own.verify(c.publicKey)),
    "LEDGER_TLS_CERT does not chain to LEDGER_TLS_CA",
  );

  // ADR-0053 decision 9: published test CAs never outside odc-test, whatever
  // the flag says; the flag only, and always, with an own cert in odc-test.
  const trustDomain = id.id.trustDomain;
  const testDomain = trustDomain === TEST_TRUST_DOMAIN;
  const published = new Set(PUBLISHED_TEST_CA_FINGERPRINTS);
  check(
    testDomain || !cas.some((c) => published.has(fingerprint(c))),
    "LEDGER_TLS_CA holds a published test CA, and LEDGER_TLS_CERT is not in trust domain odc-test",
  );
  check(
    testDomain || flag !== "1",
    "ODC_ALLOW_TEST_CERTS is set, and LEDGER_TLS_CERT is not in trust domain odc-test",
  );
  check(
    !testDomain || flag === "1",
    "LEDGER_TLS_CERT is in trust domain odc-test, and ODC_ALLOW_TEST_CERTS is not 1",
  );
  const warnings = testDomain
    ? [
        "on the published odc-test certificates (ODC_ALLOW_TEST_CERTS=1); never in production",
      ]
    : [];
  return {
    cert: pemOf(chain),
    key: keyPem,
    ca: pemOf(cas),
    deny,
    trustDomain,
    notAfterMs,
    warnings,
  };
}

/** True when `now` is inside the certificate's validity window. */
export function validAt(c: X509Certificate, now: number): boolean {
  return now >= Date.parse(c.validFrom) && now <= Date.parse(c.validTo);
}

function pemOf(certs: X509Certificate[]): string {
  return certs.map((c) => c.toString()).join("");
}

/** The daily warning while the ledger's own certificate nears expiry. */
export function expiryWarning(notAfterMs: number, now: number): string | null {
  const left = notAfterMs - now;
  if (left > EXPIRY_WARNING_MS) return null;
  const days = Math.max(0, Math.floor(left / (24 * 60 * 60 * 1000)));
  return `LEDGER_TLS_CERT expires in ${days} day(s); issue a replacement and restart`;
}

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createPrivateKey, X509Certificate } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const toolDir = dirname(fileURLToPath(import.meta.url));
const script = join(toolDir, "service-certs.sh");
const fixtures = join(toolDir, "test");
const services = ["ledger", "signer", "identity", "operator"];
const day = 86_400_000;
const testExpiry = Date.UTC(2036, 11, 31, 23, 59, 59);
const passphrase = "throwaway test CA passphrase";
const env = { ...process.env, LC_ALL: "C", ODC_CA_PASSPHRASE: passphrase };
const commandOptions = {
  encoding: "utf8",
  env,
  stdio: ["ignore", "pipe", "pipe"],
  timeout: 10_000,
};

const certPath = (dir, name) => join(dir, name + ".cert.pem");
const keyPath = (dir, name) => join(dir, name + ".key.pem");
const cert = (dir, name) =>
  new X509Certificate(readFileSync(certPath(dir, name)));

function openssl(...args) {
  return execFileSync("openssl", args, commandOptions);
}

function runScript(...args) {
  return spawnSync(script, args, commandOptions);
}

function assertSuccess(result) {
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
}

function assertRefusal(result, reason, status = 1) {
  assert.ifError(result.error);
  assert.equal(result.status, status, result.stderr);
  assert.match(result.stderr, reason);
}

function verify(dir, name, ca = "ca", purpose = "sslclient", ...options) {
  return spawnSync(
    "openssl",
    [
      "verify",
      "-x509_strict",
      "-trusted",
      certPath(dir, ca),
      "-purpose",
      purpose,
      ...options,
      certPath(dir, name),
    ],
    commandOptions,
  );
}

function assertKeyPair(dir, name, password) {
  const certificate = cert(dir, name);
  assert.equal(certificate.publicKey.asymmetricKeyType, "ec");
  assert.equal(
    certificate.publicKey.asymmetricKeyDetails.namedCurve,
    "prime256v1",
  );
  assert.ok(
    certificate.checkPrivateKey(
      createPrivateKey({
        key: readFileSync(keyPath(dir, name)),
        passphrase: password,
      }),
    ),
  );
  assert.match(
    openssl("x509", "-in", certPath(dir, name), "-noout", "-text"),
    /Signature Algorithm: ecdsa-with-SHA256/,
  );
}

function extensionLines(dir, name, extensions) {
  return openssl(
    "x509",
    "-in",
    certPath(dir, name),
    "-noout",
    "-ext",
    extensions,
  )
    .trim()
    .split("\n")
    .map((line) => line.trim());
}

function assertProfile(dir, name, domain) {
  const certificate = cert(dir, name);
  const serves = name === "ledger" || name === "signer";
  assert.equal(certificate.subjectAltName, `URI:spiffe://${domain}/${name}`);
  assert.deepEqual(
    extensionLines(dir, name, "basicConstraints,keyUsage,extendedKeyUsage"),
    [
      "X509v3 Basic Constraints: critical",
      "CA:FALSE",
      "X509v3 Key Usage: critical",
      "Digital Signature",
      "X509v3 Extended Key Usage:",
      serves
        ? "TLS Web Client Authentication, TLS Web Server Authentication"
        : "TLS Web Client Authentication",
    ],
  );
}

function assertCa(dir, name, password) {
  assertKeyPair(dir, name, password);
  assert.deepEqual(extensionLines(dir, name, "basicConstraints,keyUsage"), [
    "X509v3 Basic Constraints: critical",
    "CA:TRUE, pathlen:0",
    "X509v3 Key Usage: critical",
    "Certificate Sign, CRL Sign",
  ]);
  assert.equal(cert(dir, name).subjectAltName, undefined);
  assertSuccess(verify(dir, name, name, "any", "-check_ss_sig"));
}

let scratch;
let issuedCa;
before(() => {
  scratch = mkdtempSync(join(tmpdir(), "odc-service-certs-"));
  issuedCa = join(scratch, "issued-ca");
  assertSuccess(runScript("issue", "ca", "odc-local", issuedCa));
});
after(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

test("issue creates an encrypted two-year CA with a private output directory", () => {
  assertCa(issuedCa, "ca", passphrase);
  assert.match(
    readFileSync(keyPath(issuedCa, "ca"), "utf8"),
    /^-----BEGIN ENCRYPTED PRIVATE KEY-----/,
  );
  assert.equal(statSync(issuedCa).mode & 0o777, 0o700);
  assert.equal(statSync(keyPath(issuedCa, "ca")).mode & 0o777, 0o600);
  const certificate = cert(issuedCa, "ca");
  assert.equal(
    Date.parse(certificate.validTo) - Date.parse(certificate.validFrom),
    730 * day,
  );
});

for (const service of services) {
  test(`issue creates a 90-day ${service} certificate with its exact SAN, usage and key`, () => {
    const output = join(scratch, service);
    assertSuccess(
      runScript(
        "issue",
        "service",
        "odc-local",
        service,
        "90",
        certPath(issuedCa, "ca"),
        keyPath(issuedCa, "ca"),
        output,
      ),
    );
    assertProfile(output, service, "odc-local");
    assertKeyPair(output, service);
    const certificate = cert(output, service);
    assert.equal(
      Date.parse(certificate.validTo) - Date.parse(certificate.validFrom),
      90 * day,
    );
    assert.ok(
      Date.parse(certificate.validTo) <=
        Date.parse(cert(issuedCa, "ca").validTo),
    );
    assert.ok(certificate.verify(cert(issuedCa, "ca").publicKey));
    assert.equal(statSync(keyPath(output, service)).mode & 0o777, 0o600);
  });

  test(`published ${service} certificate has the same profile and lasts through 2036`, () => {
    assertProfile(fixtures, service, "odc-test");
    assertKeyPair(fixtures, service);
    assertSuccess(verify(fixtures, service));
    assert.equal(Date.parse(cert(fixtures, service).validTo), testExpiry);
    const server = verify(fixtures, service, "ca", "sslserver");
    if (service === "ledger" || service === "signer") {
      assertSuccess(server);
    } else {
      assertRefusal(server, /unsuitable certificate purpose/, 2);
    }
  });
}

for (const days of ["91", "0", "abc", "090"]) {
  test(`issue refuses a lifetime of ${days} days before creating output`, () => {
    const output = join(scratch, `invalid-days-${days}`);
    assertRefusal(
      runScript(
        "issue",
        "service",
        "odc-local",
        "ledger",
        days,
        certPath(issuedCa, "ca"),
        keyPath(issuedCa, "ca"),
        output,
      ),
      /between 1 and 90 days/,
    );
    assert.ok(!existsSync(output));
  });
}

test("issue refuses both published test CAs by SHA-256 fingerprint", () => {
  for (const name of ["ca", "other-ca"]) {
    const copiedCert = certPath(scratch, `copied-${name}`);
    copyFileSync(certPath(fixtures, name), copiedCert);
    const output = join(scratch, `issued-by-${name}`);
    assertRefusal(
      runScript(
        "issue",
        "service",
        "odc-local",
        "ledger",
        "1",
        copiedCert,
        keyPath(fixtures, name),
        output,
      ),
      /published test CA.*Use a private CA/,
    );
    assert.ok(!existsSync(output));
  }
});

test("issue refuses a CA with a key on a different curve", () => {
  const otherCurve = join(scratch, "other-curve");
  const key = keyPath(scratch, "other-curve");
  openssl(
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-384",
    "-noenc",
    "-config",
    "/dev/null",
    "-subj",
    "/CN=Other curve CA",
    "-keyout",
    key,
    "-out",
    otherCurve,
  );
  const output = join(scratch, "wrong-curve");
  assertRefusal(
    runScript(
      "issue",
      "service",
      "odc-local",
      "ledger",
      "1",
      otherCurve,
      key,
      output,
    ),
    /CA certificate must use ECDSA P-256/,
  );
  assert.ok(!existsSync(output));
});

test("issue refuses a leaf that would outlive an otherwise valid CA", () => {
  const shortCa = join(scratch, "short-ca");
  openssl(
    "req",
    "-new",
    "-x509",
    "-sha256",
    "-days",
    "1",
    "-config",
    "/dev/null",
    "-subj",
    "/CN=Short-lived test CA",
    "-addext",
    "basicConstraints=critical,CA:TRUE,pathlen:0",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
    "-addext",
    "subjectKeyIdentifier=hash",
    "-key",
    keyPath(issuedCa, "ca"),
    "-passin",
    "env:ODC_CA_PASSPHRASE",
    "-out",
    shortCa,
  );
  const output = join(scratch, "outlives-ca");
  assertRefusal(
    runScript(
      "issue",
      "service",
      "odc-local",
      "ledger",
      "2",
      shortCa,
      keyPath(issuedCa, "ca"),
      output,
    ),
    /would outlive its CA/,
  );
  assert.ok(!existsSync(output));
});

test("issue refuses an unknown service and invalid or reserved trust domains", () => {
  const output = join(scratch, "invalid-identity");
  const args = ["1", certPath(issuedCa, "ca"), keyPath(issuedCa, "ca"), output];
  assertRefusal(
    runScript("issue", "service", "odc-local", "tally", ...args),
    /Unknown service/,
  );
  assertRefusal(
    runScript("issue", "service", "odc-local,DNS:local", "ledger", ...args),
    /Invalid trust domain/,
  );
  for (const domain of ["odc-test", "odc-wrong"]) {
    const reason = new RegExp(
      `${domain}.*reserved.*Use a different trust domain`,
    );
    assertRefusal(runScript("issue", "ca", domain, output), reason);
    assertRefusal(
      runScript("issue", "service", domain, "ledger", ...args),
      reason,
    );
  }
  assert.ok(!existsSync(output));
});

test("issue refuses repository output through a direct path or a symlink", () => {
  const alias = join(scratch, "repository-alias");
  symlinkSync(toolDir, alias, "dir");
  for (const parent of [toolDir, alias]) {
    const output = join(parent, "should-not-be-created");
    assertRefusal(
      runScript("issue", "ca", "odc-local", output),
      /outside the repository tree/,
    );
    assert.ok(!existsSync(output));
  }
});

test("issue refuses to overwrite existing output", () => {
  const original = readFileSync(keyPath(issuedCa, "ca"), "utf8");
  assertRefusal(
    runScript("issue", "ca", "odc-local", issuedCa),
    /already exists/,
  );
  assert.equal(readFileSync(keyPath(issuedCa, "ca"), "utf8"), original);
});

test("wrong-ca validates under the other CA alone", () => {
  assertRefusal(
    verify(fixtures, "wrong-ca"),
    /unable to get local issuer certificate/,
    2,
  );
  assertSuccess(verify(fixtures, "wrong-ca", "other-ca"));
  assert.equal(
    cert(fixtures, "wrong-ca").subjectAltName,
    "URI:spiffe://odc-test/identity",
  );
});

test("expired is refused for time and otherwise validates at a time within its window", () => {
  assertRefusal(
    verify(fixtures, "expired"),
    /0 depth lookup: certificate has expired/,
    2,
  );
  assertSuccess(
    verify(fixtures, "expired", "ca", "sslclient", "-attime", "1590969600"),
  );
  assert.equal(
    cert(fixtures, "expired").subjectAltName,
    "URI:spiffe://odc-test/identity",
  );
});

test("wrong-usage validates as a server but is refused for client authentication", () => {
  assertRefusal(
    verify(fixtures, "wrong-usage"),
    /unsuitable certificate purpose/,
    2,
  );
  assertSuccess(verify(fixtures, "wrong-usage", "ca", "sslserver"));
  assert.equal(
    cert(fixtures, "wrong-usage").subjectAltName,
    "URI:spiffe://odc-test/ledger",
  );
});

const rejectedNames = {
  "wrong-trust-domain": "URI:spiffe://odc-wrong/identity",
  "two-uri-sans":
    "URI:spiffe://odc-test/identity, URI:spiffe://odc-test/operator",
  "no-uri-san": undefined,
  "unadmitted-caller": "URI:spiffe://odc-test/tally",
};
for (const [name, san] of Object.entries(rejectedNames)) {
  test(`${name} passes chain and usage verification and carries the refusal-triggering SAN`, () => {
    assertSuccess(verify(fixtures, name));
    assert.equal(cert(fixtures, name).subjectAltName, san);
  });
}

function assertFingerprints(dir) {
  const listed = readFileSync(join(dir, "fingerprints.txt"), "utf8")
    .trimEnd()
    .split("\n");
  const caNames = readdirSync(dir)
    .filter((file) => file.endsWith(".cert.pem"))
    .map((file) => file.slice(0, -".cert.pem".length))
    .filter((name) => cert(dir, name).ca)
    .sort();
  assert.deepEqual(caNames, ["ca", "other-ca"]);
  const fingerprints = caNames.map((name) =>
    cert(dir, name).fingerprint256.replaceAll(":", "").toLowerCase(),
  );
  assert.deepEqual(listed, fingerprints);
  assert.equal(new Set(listed).size, 2);
  return listed;
}

test("the fingerprint file lists both published CAs and all fixture keys match", () => {
  assertFingerprints(fixtures);
  for (const name of ["ca", "other-ca"]) {
    assertCa(fixtures, name);
    assert.equal(Date.parse(cert(fixtures, name).validTo), testExpiry);
  }
  for (const name of [
    "expired",
    "wrong-ca",
    "wrong-usage",
    ...Object.keys(rejectedNames),
  ]) {
    assertKeyPair(fixtures, name);
    if (name !== "expired")
      assert.equal(Date.parse(cert(fixtures, name).validTo), testExpiry);
  }
});

test("test-set replaces the fixtures on regeneration and prints both new fingerprints", () => {
  const toolCopy = join(scratch, "tools", "service-certs");
  mkdirSync(toolCopy, { recursive: true });
  const scriptCopy = join(toolCopy, "service-certs.sh");
  copyFileSync(script, scriptCopy);
  const destination = join(toolCopy, "test");

  assertSuccess(spawnSync(scriptCopy, ["test-set"], commandOptions));
  const initial = assertFingerprints(destination);
  const result = spawnSync(scriptCopy, ["test-set"], commandOptions);
  assertSuccess(result);
  const regenerated = assertFingerprints(destination);
  assert.ok(regenerated.every((fingerprint) => !initial.includes(fingerprint)));
  assert.deepEqual(
    readdirSync(destination).sort(),
    readdirSync(fixtures).sort(),
  );
  const [instruction, ...printed] = result.stdout.trimEnd().split("\n");
  assert.match(instruction, /APPEND.*each service's constants.*Never delete/);
  assert.deepEqual(printed, regenerated);
  assertSuccess(verify(destination, "identity"));
  assertSuccess(verify(destination, "wrong-ca", "other-ca"));
  assert.equal(
    cert(destination, "identity").subjectAltName,
    "URI:spiffe://odc-test/identity",
  );
  assert.equal(
    cert(destination, "wrong-trust-domain").subjectAltName,
    "URI:spiffe://odc-wrong/identity",
  );
});

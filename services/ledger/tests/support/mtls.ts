// The published mutual-TLS test set (tools/service-certs/test/, ADR-0053
// decision 9), read as data files by path, and an HTTPS client that presents
// one of its certificates. No source is imported from tools/.
import { X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:https";
import { fileURLToPath } from "node:url";
import { tlsConfig, type TlsConfig } from "../../src/tls/config.js";
import { fingerprint } from "../../src/tls/identity.js";

/** Compiled to dist/tests/support/, five levels below the repository root. */
export const CERT_DIR = fileURLToPath(
  new URL("../../../../../tools/service-certs/test/", import.meta.url),
);

export function pem(file: string): string {
  return readFileSync(`${CERT_DIR}${file}`, "utf8");
}

/** The deny-list fingerprint of `<name>.cert.pem`. */
export function certFingerprint(name: string): string {
  return fingerprint(new X509Certificate(pem(`${name}.cert.pem`)));
}

/** The ledger's TLS environment on the test set, with `over` applied. */
type Env = Record<string, string | undefined>;

export function tlsEnv(over: Env = {}): Env {
  return {
    LEDGER_TLS_CERT: pem("ledger.cert.pem"),
    LEDGER_TLS_KEY: pem("ledger.key.pem"),
    LEDGER_TLS_CA: pem("ca.cert.pem"),
    LEDGER_TLS_DENY: "",
    ODC_ALLOW_TEST_CERTS: "1",
    ...over,
  };
}

export function testTls(over: Env = {}): TlsConfig {
  return tlsConfig(tlsEnv(over));
}

/**
 * A client certificate: a test-set name (`<name>.cert.pem`), PEM text made by
 * `mint`, or none.
 */
export type As = string | null | { cert: string; key: string };

/** Client TLS options presenting `as`. */
export function clientCert(as: As): { cert?: string; key?: string } {
  if (as === null) return {};
  if (typeof as !== "string") return as;
  return { cert: pem(`${as}.cert.pem`), key: pem(`${as}.key.pem`) };
}

/**
 * Runs openssl commands (space-separated words; none contains a space) in a
 * fresh temporary directory, whose path is `$D` in each command and which is
 * removed afterwards (`$T` is the published test-set directory), and returns the named output files' text. Certificates
 * the published set must not hold are made this way, per test.
 */
export function mint(commands: string[], outputs: string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "ledger-tls-"));
  try {
    for (const c of commands) {
      const args = c.replaceAll("$D", dir).replaceAll("$T", CERT_DIR);
      execFileSync("openssl", args.split(" "), { cwd: dir, stdio: "pipe" });
    }
    return outputs.map((f) => readFileSync(join(dir, f), "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** openssl's self-signed or CA-issued P-256 certificate request prefix. */
export const REQ =
  "req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes";

export interface CallInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** Default `operator`. */
  as?: As;
}

/**
 * One HTTPS request over a fresh connection, presenting `as`'s certificate.
 * The server is accepted only if it chains to the test CA and its single URI
 * SAN is spiffe://odc-test/ledger (ADR-0053 decision 7; it has no DNS SAN, so
 * the hostname check is replaced, not disabled). Rejects when the connection
 * fails with no HTTP response.
 */
export function call(url: string, init: CallInit = {}): Promise<Response> {
  const as = init.as === undefined ? "operator" : init.as;
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: init.method ?? "GET",
        headers: init.headers ?? {},
        agent: false,
        ca: pem("ca.cert.pem"),
        ...clientCert(as),
        checkServerIdentity: (_host, cert) =>
          cert.subjectaltname === "URI:spiffe://odc-test/ledger"
            ? undefined
            : new Error("server is not spiffe://odc-test/ledger"),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("error", reject);
        res.on("end", () => {
          const type = res.headers["content-type"] ?? "";
          const headers = { "content-type": type };
          const status = res.statusCode ?? 0;
          resolve(new Response(Buffer.concat(chunks), { status, headers }));
        });
      },
    );
    req.on("error", reject);
    req.end(init.body);
  });
}

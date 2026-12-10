// The published mutual-TLS test set (tools/service-certs/test/, ADR-0053
// decision 9), read as data files by path, and openssl-minted certificates
// the set must not hold. No source is imported from tools/.
import { X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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

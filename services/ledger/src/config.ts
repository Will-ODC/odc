import { ConfigError } from "./config-error.js";
import { databaseUrl } from "./db/config.js";
import { tlsConfig, type TlsConfig } from "./tls/config.js";

export { ConfigError } from "./config-error.js";

/**
 * The server's environment. Every name is ledger-owned (see src/db/config.ts
 * for why never a bare DATABASE_URL).
 *
 * - LEDGER_DATABASE_URL: required. In production the runtime role
 *   `ledger_app` (SELECT, INSERT only); migrations run separately, as the owner.
 * - LEDGER_PUBLIC_PORT / LEDGER_PUBLIC_HOST: the read API. Default 8090 on
 *   every interface.
 * - LEDGER_INTERNAL_PORT / LEDGER_INTERNAL_HOST: the write path. Default 8091
 *   on loopback; set the host to a private interface only, never a public one.
 * - LEDGER_TLS_CERT / _KEY / _CA / _DENY, ODC_ALLOW_TEST_CERTS: the internal
 *   port's mutual TLS (src/tls/config.ts, API.md "Internal port").
 * - LEDGER_SIGNER_URL: required. The signer's base URL (ADR-0043); the
 *   ledger's only outbound call, on the ballot write path.
 */
type Env = Readonly<Record<string, string | undefined>>;

export interface ServerConfig {
  databaseUrl: string;
  publicPort: number;
  publicHost: string;
  internalPort: number;
  internalHost: string;
  signerUrl: string;
  tls: TlsConfig;
}

function port(env: Env, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === "") return fallback;
  if (!/^(0|[1-9][0-9]{0,4})$/.test(raw) || Number(raw) > 65535) {
    throw new ConfigError(`${name} must be a port number, got "${raw}"`);
  }
  return Number(raw);
}

function host(env: Env, name: string, fallback: string): string {
  const raw = env[name]?.trim();
  return raw === undefined || raw === "" ? fallback : raw;
}

export function serverConfig(
  env: Env = process.env,
  now: number = Date.now(),
): ServerConfig {
  const url = databaseUrl(env);
  if (url === undefined) throw new ConfigError("LEDGER_DATABASE_URL is unset");
  const signerUrl = env["LEDGER_SIGNER_URL"]?.trim();
  if (signerUrl === undefined || signerUrl === "") {
    throw new ConfigError("LEDGER_SIGNER_URL is unset");
  }
  let parsed: URL | null = null;
  try {
    parsed = new URL(signerUrl);
  } catch {
    parsed = null;
  }
  if (parsed === null || !["http:", "https:"].includes(parsed.protocol)) {
    throw new ConfigError(
      // Never echo the value: a mistyped URL may carry credentials.
      "LEDGER_SIGNER_URL must be an http(s) URL",
    );
  }
  return {
    databaseUrl: url,
    signerUrl,
    publicPort: port(env, "LEDGER_PUBLIC_PORT", 8090),
    publicHost: host(env, "LEDGER_PUBLIC_HOST", "0.0.0.0"),
    internalPort: port(env, "LEDGER_INTERNAL_PORT", 8091),
    internalHost: host(env, "LEDGER_INTERNAL_HOST", "127.0.0.1"),
    tls: tlsConfig(env, now),
  };
}

import { X509Certificate, constants } from "node:crypto";
import type { Socket } from "node:net";
import type { Server as TlsServer, TLSSocket } from "node:tls";
import { CLIENT_AUTH, validAt, type TlsConfig } from "./config.js";
import { fingerprint, serviceId } from "./identity.js";

/**
 * The internal port's mutual TLS (ADR-0053 decisions 3, 6). OpenSSL refuses,
 * during the handshake, a client with no certificate or one that does not
 * chain to LEDGER_TLS_CA, is outside its validity window or lacks
 * clientAuth. Every connection that completes the handshake is then checked
 * here, before HTTP sees a byte: deny list, exactly one URI SAN, own trust
 * domain, admitted service. A refusal closes the connection with no HTTP
 * response. A request header never names a caller.
 */

/** The services this port admits (API.md, "Mutual TLS and admitted callers"). */
export type Caller = "identity" | "operator";
const ADMITTED: ReadonlySet<string> = new Set<Caller>(["identity", "operator"]);

export interface Refusal {
  reason: string;
  /** The presented URI SAN, when there is exactly one. */
  uri?: string;
}

/**
 * Node's https server options for the port: TLS 1.3, P-256 / SHA-256 only.
 * No session resumption (no tickets; Node keeps no internal session cache),
 * so every connection is a full handshake whose client certificate OpenSSL
 * verifies afresh.
 */
export function httpsOptions(tls: TlsConfig) {
  return {
    cert: tls.cert,
    key: tls.key,
    ca: tls.ca,
    requestCert: true,
    rejectUnauthorized: true,
    minVersion: "TLSv1.3" as const,
    maxVersion: "TLSv1.3" as const,
    sigalgs: "ecdsa_secp256r1_sha256",
    secureOptions: constants.SSL_OP_NO_TICKET,
  };
}

export type AdmitResult =
  { ok: true; caller: Caller } | { ok: false; refusal: Refusal };

const refuse = (reason: string, uri?: string): AdmitResult => ({
  ok: false,
  refusal: uri === undefined ? { reason } : { reason, uri },
});

/** Maps a chain-verified client certificate to an admitted caller, or a refusal. */
export function admit(
  cert: X509Certificate,
  tls: Pick<TlsConfig, "deny" | "trustDomain">,
  now: number = Date.now(),
): AdmitResult {
  if (tls.deny.has(fingerprint(cert))) return refuse("denied");
  // Rechecked here, whatever OpenSSL decided: a leaf with no extended key
  // usage is unrestricted to OpenSSL, and a resumed session is not re-verified.
  if (!validAt(cert, now)) return refuse("expired");
  if (cert.keyUsage?.includes(CLIENT_AUTH) !== true) {
    return refuse("wrong_usage");
  }
  const id = serviceId(cert);
  if (!id.ok) return refuse(id.reason, id.uri);
  if (id.id.trustDomain !== tls.trustDomain) {
    return refuse("wrong_trust_domain", id.uri);
  }
  if (!ADMITTED.has(id.id.service)) return refuse("not_admitted", id.uri);
  return { ok: true, caller: id.id.service as Caller };
}

/** OpenSSL's verification results that name a reason; any other is untrusted. */
const VERIFY_REASONS: Readonly<Record<string, string>> = {
  CERT_HAS_EXPIRED: "expired",
  CERT_NOT_YET_VALID: "not_yet_valid",
  INVALID_PURPOSE: "wrong_usage",
};
const NO_CERT = "ERR_SSL_PEER_DID_NOT_RETURN_A_CERTIFICATE";

/**
 * Installs the post-handshake check on `server` and returns the lookup from
 * a connection to its verified caller. It runs before Node's HTTP layer
 * attaches to the connection, so a refused one never reaches a route.
 */
export function requireCallers(
  server: TlsServer,
  tls: Pick<TlsConfig, "deny" | "trustDomain">,
  onRefused: (r: Refusal) => void,
): (socket: Socket) => Caller | undefined {
  const callers = new WeakMap<Socket, Caller>();
  server.prependListener("secureConnection", (socket: TLSSocket) => {
    const raw = socket.authorized ? socket.getPeerCertificate().raw : undefined;
    const result: AdmitResult =
      raw === undefined
        ? refuse("untrusted")
        : admit(new X509Certificate(raw), tls);
    if (result.ok) {
      callers.set(socket, result.caller);
      return;
    }
    socket.destroy();
    onRefused(result.refusal);
  });
  server.on("tlsClientError", (err: Error & { code?: string }, socket) => {
    const verify = socket.authorizationError as unknown;
    let reason = err.code === NO_CERT ? "no_certificate" : "handshake_failed";
    if (typeof verify === "string")
      reason = VERIFY_REASONS[verify] ?? "untrusted";
    onRefused({ reason });
  });
  return (socket) => callers.get(socket);
}

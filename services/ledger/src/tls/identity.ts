import type { X509Certificate } from "node:crypto";

/**
 * Service identity from a certificate (ADR-0053 decision 5): exactly one URI
 * SAN, `spiffe://<trust-domain>/<service>`. Nothing else in a certificate
 * (common name, DNS or IP SANs) ever names a caller.
 */

export const TEST_TRUST_DOMAIN = "odc-test";

const SPIFFE =
  /^spiffe:\/\/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)$/;

export interface ServiceId {
  trustDomain: string;
  service: string;
}

type Reason = "no_uri_san" | "several_uri_sans" | "malformed_san";
export type SanResult =
  | { ok: true; id: ServiceId; uri: string }
  | { ok: false; reason: Reason; uri?: string };

/**
 * The certificate's single SPIFFE URI SAN. Node renders SANs as
 * `"URI:a, DNS:b"` and quotes any value holding a separator or quote; no
 * valid SPIFFE ID needs quoting, so any quote makes the whole SAN malformed
 * rather than risk splitting it wrongly.
 */
export function serviceId(cert: X509Certificate): SanResult {
  const san = cert.subjectAltName ?? "";
  if (san.includes('"')) return { ok: false, reason: "malformed_san" };
  const uris = san.split(", ").filter((e) => e.startsWith("URI:"));
  if (uris.length !== 1) {
    const reason = uris.length === 0 ? "no_uri_san" : "several_uri_sans";
    return { ok: false, reason };
  }
  const uri = (uris[0] as string).slice("URI:".length);
  const m = SPIFFE.exec(uri);
  if (m === null) return { ok: false, reason: "malformed_san", uri };
  const id = { trustDomain: m[1] as string, service: m[2] as string };
  return { ok: true, uri, id };
}

/** SHA-256 of the DER certificate, 64 lowercase hex (the deny-list form). */
export function fingerprint(cert: X509Certificate): string {
  return cert.fingerprint256.replaceAll(":", "").toLowerCase();
}

/**
 * SHA-256 fingerprints (DER, lowercase hex) of every CA certificate ever
 * published under tools/service-certs/test/ (ADR-0053 decision 9). Their keys
 * are public, so a ledger outside trust domain `odc-test` refuses to start if
 * its CA bundle holds any of them.
 *
 * APPEND-ONLY. When the test set is regenerated, append its new CA
 * fingerprints here; never delete one, because old test CA keys stay public in
 * git history. Compiled in on purpose: the ledger never reads tools/ at run time.
 * tests/tls/config.test.ts checks the committed set is a subset of this list.
 */
export const PUBLISHED_TEST_CA_FINGERPRINTS: readonly string[] = [
  // tools/service-certs test set of #812 (0fd440c): test CA, then other CA.
  "f5f1b5b7edd45767693bf734b771a66b438f6db58bccb85f62143a3a2a65336f",
  "ae985bee6ec9eb0c56b1b8505ee5a0d5bfbbd4a56ea64454b3cd7d9e958086d1",
];

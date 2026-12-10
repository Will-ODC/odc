**The test keys in `test/` are public. Never use them in production.**
**Append every new test CA fingerprint to each service's constants. Never delete old fingerprints.** Old test CA keys remain public in Git history.

# ODC service certificates

This tool implements [ADR-0053 build step 1](../../docs/decisions/0053-service-authentication-mtls.md). It uses Bash and OpenSSL 3.

## Issue a CA and a service certificate

Run from the repository root on the machine that holds the CA. In these examples `/path/to/offline/odc` is an existing directory outside the repository. Each output directory must be new.

```sh
tools/service-certs/service-certs.sh issue ca odc-prod /path/to/offline/odc/ca
tools/service-certs/service-certs.sh issue service odc-prod ledger 90 \
  /path/to/offline/odc/ca/ca.cert.pem /path/to/offline/odc/ca/ca.key.pem \
  /path/to/offline/odc/ledger
```

The CA command creates `ca.cert.pem` and an encrypted `ca.key.pem` with a 730-day certificate lifetime. OpenSSL prompts for the CA passphrase. For unattended issuance on the CA host, supply a nonempty `ODC_CA_PASSPHRASE` in the process environment. Keep the CA key offline.

Use the same trust domain throughout an environment. The script accepts lowercase letters, digits, dots, and hyphens, with an alphanumeric first and last character. Each service command creates a `<service>.cert.pem` and a private `<service>.key.pem`. Choose 1–90 days and a CA that remains valid through the requested expiry. All four service certificates carry `clientAuth`, and ledger and signer also carry `serverAuth`.

The trust domains `odc-test` and `odc-wrong` are reserved for `test-set`. Service issuance refuses CA certificates whose SHA-256 fingerprints appear in `test/fingerprints.txt`. Use a private CA for your environment.

## Regenerate the published test set

```sh
tools/service-certs/service-certs.sh test-set
pnpm --filter @odc/service-certs test
```

Regeneration replaces the published keys and certificates with fresh pairs. The valid fixtures expire on December 31, 2036, at 23:59:59 UTC. The script prints the two new SHA-256 fingerprints and writes them to `test/fingerprints.txt`, primary CA first and other CA second. The file describes the current fixtures. Each service's constants accumulate the fingerprints from every published generation.

Regeneration uses the Git-ignored `tools/service-certs/.test-set-in-progress/` directory for temporary files.

Use `ca.cert.pem` as the normal fixture trust root. Each PEM certificate has a matching `<name>.key.pem` file in the same directory.

| Fixture              | Refusal it exercises                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------- |
| `wrong-trust-domain` | A trusted client presents `spiffe://odc-wrong/identity`.                                    |
| `wrong-ca`           | An otherwise valid client chains to `other-ca.cert.pem`.                                    |
| `expired`            | An otherwise valid client expired on January 1, 2021.                                       |
| `two-uri-sans`       | A trusted client presents both the identity and operator URIs.                              |
| `no-uri-san`         | A trusted client presents a certificate without any URI SAN (no SAN at all).                |
| `unadmitted-caller`  | A trusted client presents `spiffe://odc-test/tally`, which none of the private ports admit. |
| `wrong-usage`        | A trusted ledger certificate has only `serverAuth` and fails client authentication.         |

Use a normal service certificate with its fingerprint on the configured deny list to test revocation. To test a missing client certificate, connect without supplying one.

#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
unset CDPATH
umask 077

tool_dir=$(dirname -- "$(realpath -- "${BASH_SOURCE[0]}")")

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'USAGE'
Usage:
  service-certs.sh issue ca TRUST_DOMAIN OUTPUT_DIR
  service-certs.sh issue service TRUST_DOMAIN SERVICE DAYS CA_CERT CA_KEY OUTPUT_DIR
  service-certs.sh test-set
USAGE
}

# The parent must already exist. A new destination avoids following output
# symlinks or overwriting existing keys. Check physical paths and Git worktrees.
new_output_path() {
  local parent name ancestor
  parent=$(cd -P -- "$(dirname -- "$1")" && pwd) || fail "Output parent must exist."
  name=$(basename -- "$1")
  [[ -n $1 && $name != / && $name != . && $name != .. ]] || fail "Invalid output directory."
  case "$parent/" in
    "$(dirname -- "$(dirname -- "$tool_dir")")/"*) fail "Keys must be issued outside the repository tree." ;;
  esac
  ancestor=$parent
  while [[ $ancestor != / ]]; do
    if [[ -e $ancestor/.git || -L $ancestor/.git ]]; then
      fail "Keys must be issued outside the repository tree."
    fi
    ancestor=$(dirname -- "$ancestor")
  done
  [[ ! -e $parent/$name && ! -L $parent/$name ]] || fail "Output directory already exists."
  printf '%s/%s\n' "${parent%/}" "$name"
}

make_request() {
  local name=$1 subject=$2
  openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$name.key.pem"
  openssl req -new -sha256 -config /dev/null -key "$name.key.pem" \
    -subj "/CN=$subject" -out "$name.csr"
}

ca_profile() {
  cat <<'CONFIG'
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
CONFIG
}

leaf_profile() {
  printf '%s\n' \
    'basicConstraints = critical,CA:FALSE' \
    'keyUsage = critical,digitalSignature' \
    "extendedKeyUsage = $1" \
    'subjectKeyIdentifier = hash' \
    'authorityKeyIdentifier = keyid:always'
  if [[ -n $2 ]]; then
    printf 'subjectAltName = %s\n' "$2"
  fi
}

sign_request() {
  local name=$1
  shift
  # Each signature uses an isolated CA database and a random serial.
  : > index.txt
  cat > signing.cnf <<'CONFIG'
[ca]
default_ca = issuer
[issuer]
database = index.txt
serial = serial
new_certs_dir = .
default_md = sha256
policy = subject
[subject]
commonName = supplied
[profile]
CONFIG
  cat profile.cnf >> signing.cnf
  openssl ca -batch -notext -rand_serial -config signing.cnf -extensions profile \
    -in "$name.csr" -out "$name.cert.pem" "$@" >/dev/null
}

end_date() {
  openssl x509 -in "$1" -noout -enddate -dateopt iso_8601
}

ca_fingerprint() {
  local fingerprint
  fingerprint=$(openssl x509 -in "$1" -noout -fingerprint -sha256) || return 1
  fingerprint=${fingerprint#*=}
  printf '%s\n' "${fingerprint//:/}" | tr 'A-F' 'a-f'
}

service_eku() {
  case "$1" in
    ledger|signer) printf '%s\n' clientAuth,serverAuth ;;
    identity|operator) printf '%s\n' clientAuth ;;
    *) fail "Unknown service. Use ledger, signer, identity or operator." ;;
  esac
}

issue() {
  local kind=${1-} domain=${2-} service days eku ca_cert ca_key output name ca_public_key ca_end leaf_end
  local fingerprint passphrase_source=
  [[ $domain =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || fail "Invalid trust domain."
  case "$domain" in
    odc-test|odc-wrong)
      fail "Trust domain '$domain' is reserved for the published test set. Use a different trust domain for issue, or run test-set to regenerate fixtures."
      ;;
  esac
  if [[ ${ODC_CA_PASSPHRASE+x} ]]; then
    [[ -n $ODC_CA_PASSPHRASE ]] || fail "ODC_CA_PASSPHRASE must be nonempty."
    passphrase_source=env:ODC_CA_PASSPHRASE
  fi

  case "$kind:$#" in
    ca:3)
      output=$(new_output_path "$3")
      name=ca
      ;;
    service:7)
      service=$3 days=$4
      eku=$(service_eku "$service")
      [[ $days =~ ^[1-9][0-9]?$ ]] && (( days <= 90 )) ||
        fail "Service certificate lifetime must be between 1 and 90 days."
      ca_cert=$(realpath -- "$5")
      ca_key=$(realpath -- "$6")
      fingerprint=$(ca_fingerprint "$ca_cert")
      if grep -Fx -- "$fingerprint" "$tool_dir/test/fingerprints.txt" >/dev/null; then
        fail "Refusing to sign with a published test CA. Use a private CA for this environment."
      else
        [[ $? == 1 ]] || fail "Could not check the published test CA fingerprints. Restore test/fingerprints.txt and retry."
      fi
      ca_end=$(end_date "$ca_cert")
      output=$(new_output_path "$7")
      ca_public_key=$(openssl x509 -in "$ca_cert" -noout -pubkey | openssl pkey -pubin -noout -text)
      [[ $ca_public_key == *"ASN1 OID: prime256v1"* ]] || fail "CA certificate must use ECDSA P-256."
      name=$service
      ;;
    *) usage >&2; exit 1 ;;
  esac

  scratch=$(mktemp -d "${output%/*}/.service-certs.XXXXXXXX")
  cd -- "$scratch"
  if [[ $kind == ca ]]; then
    openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 \
      -aes-256-cbc ${passphrase_source:+-pass} ${passphrase_source:+"$passphrase_source"} \
      -out ca.key.pem
    ca_profile > ca.cnf
    openssl req -new -x509 -sha256 -days 730 -config ca.cnf \
      -extensions default ${passphrase_source:+-passin} ${passphrase_source:+"$passphrase_source"} \
      -key ca.key.pem \
      -subj "/CN=ODC $domain CA" -out ca.cert.pem
  else
    make_request "$service" "$service"
    leaf_profile "$eku" "URI:spiffe://$domain/$service" > profile.cnf
    sign_request "$service" -cert "$ca_cert" -keyfile "$ca_key" \
      ${passphrase_source:+-passin} ${passphrase_source:+"$passphrase_source"} \
      -days "$days"
    leaf_end=$(end_date "$service.cert.pem")
    [[ $leaf_end > $ca_end ]] && fail "Service certificate would outlive its CA."
    openssl verify -x509_strict -purpose sslclient -trusted "$ca_cert" "$service.cert.pem" >/dev/null
  fi
  mkdir -m 700 -- "$output"
  mv -- "$name.key.pem" "$name.cert.pem" "$output/"
}

fixture_ca() {
  local name=$1 subject=$2
  make_request "$name" "$subject"
  ca_profile > profile.cnf
  sign_request "$name" -selfsign -keyfile "$name.key.pem" \
    -startdate 20200101000000Z -enddate 20361231235959Z
}

fixture_leaf() {
  local name=$1 issuer=$2 eku=$3 san=$4 until=${5:-20361231235959Z}
  make_request "$name" "$name"
  leaf_profile "$eku" "$san" > profile.cnf
  sign_request "$name" -cert "$issuer.cert.pem" -keyfile "$issuer.key.pem" \
    -startdate 20200101000000Z -enddate "$until"
}

test_set() {
  local destination="$tool_dir/test" service ca file
  # A fixed scratch directory also serializes regenerations in this checkout.
  mkdir -- "$tool_dir/.test-set-in-progress" || fail "Test-set regeneration is already in progress."
  scratch="$tool_dir/.test-set-in-progress"
  cd -- "$scratch"

  fixture_ca ca "ODC odc-test CA"
  fixture_ca other-ca "ODC odc-test other CA"
  for service in ledger signer identity operator; do
    fixture_leaf "$service" ca "$(service_eku "$service")" "URI:spiffe://odc-test/$service"
  done
  fixture_leaf wrong-trust-domain ca clientAuth URI:spiffe://odc-wrong/identity
  fixture_leaf wrong-ca other-ca clientAuth URI:spiffe://odc-test/identity
  fixture_leaf expired ca clientAuth URI:spiffe://odc-test/identity 20210101000000Z
  fixture_leaf two-uri-sans ca clientAuth URI:spiffe://odc-test/identity,URI:spiffe://odc-test/operator
  fixture_leaf no-uri-san ca clientAuth ""
  fixture_leaf unadmitted-caller ca clientAuth URI:spiffe://odc-test/tally
  fixture_leaf wrong-usage ca serverAuth URI:spiffe://odc-test/ledger

  for ca in ca other-ca; do
    ca_fingerprint "$ca.cert.pem" >> fingerprints.txt
  done

  if [[ -L $destination || ( -e $destination && ! -d $destination ) ]]; then
    fail "Test-set destination must be a directory."
  fi
  for file in *.cert.pem *.key.pem fingerprints.txt; do
    if [[ -L $destination/$file || ( -e $destination/$file && ! -f $destination/$file ) ]]; then
      fail "Test-set destination is not a regular file: $file"
    fi
  done
  if [[ -d $destination ]]; then
    cp -pR -- "$destination" published
  else
    mkdir -m 755 -- published
  fi
  chmod 644 *.cert.pem *.key.pem fingerprints.txt
  mv -- *.cert.pem *.key.pem fingerprints.txt published/
  # Publish a complete set. The exit handler restores the previous directory
  # if installing the replacement fails after the first rename.
  if [[ -d $destination ]]; then
    mv -- "$destination" previous-test-set
  fi
  mv -- published "$destination"
  printf '%s\n' "APPEND these CA fingerprints to each service's constants. Never delete old fingerprints."
  cat "$destination/fingerprints.txt"
}

cleanup() {
  [[ -n $scratch ]] || return 0
  if [[ -d $scratch/previous-test-set && ! -e $tool_dir/test ]]; then
    mv -- "$scratch/previous-test-set" "$tool_dir/test" || return 1
  fi
  rm -rf -- "$scratch"
}

scratch=
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

case "${1-}" in
  issue) shift; issue "$@" ;;
  test-set) [[ $# == 1 ]] || fail "test-set takes no arguments."; test_set ;;
  -h|--help) usage ;;
  *) usage >&2; exit 1 ;;
esac

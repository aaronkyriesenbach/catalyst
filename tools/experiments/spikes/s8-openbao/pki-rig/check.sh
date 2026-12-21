set -eu

. "$(dirname "$0")/env.sh"
pulumi_env

command -v openssl >/dev/null || {
  echo "openssl is required (nix shell nixpkgs#openssl -c bash $0)" >&2
  exit 1
}

passed=0
failed=0

assert() {
  local name=$1
  shift
  if "$@" >/dev/null 2>&1; then
    passed=$((passed + 1))
    echo "ok   $name"
  else
    failed=$((failed + 1))
    echo "FAIL $name"
  fi
}

refuses() {
  ! "$@" >/dev/null 2>&1
}

stack() {
  (cd "$here/pulumi" && VAULT_TOKEN=$(jq -r .root_token "$work/init.json") pulumi "$@")
}

(cd "$here/pulumi" && { pulumi stack select rig 2>/dev/null || pulumi stack init rig >/dev/null; })

for policy in downstream-internal downstream-external; do
  bao_policy_write "$policy" \
    "$repo/clusters/platform/infra/openbao/policies/$policy.hcl" >/dev/null
done

bao_root secrets enable -path=secret -version=2 kv >/dev/null 2>&1 || true
bao_root kv put secret/internal/app password=internal-value >/dev/null
bao_root kv put secret/external/app password=external-value >/dev/null

assert "pulumi up succeeds" stack up --yes --skip-preview
assert "preview shows no changes after up" stack preview --expect-no-changes
stack stack output --show-secrets rootCertPem >"$work/root.pem"

for cluster in internal external; do
  mount=pki-$cluster
  role=$cluster-certs
  other=external
  [ "$cluster" = external ] && other=internal
  intermediate=$work/$cluster-intermediate.pem
  leaf=$work/$cluster-leaf.pem
  crl=$work/$cluster-crl.pem
  token_file=$work/$cluster-token

  curl -sf --cacert "$bao_ca" "$bao_url/v1/$mount/ca/pem" >"$intermediate"
  assert "$cluster: intermediate subject" \
    sh -c "openssl x509 -in '$intermediate' -noout -subject | rg -q 'lab53 $cluster intermediate ca'"
  assert "$cluster: intermediate chains to the root" \
    openssl verify -CAfile "$work/root.pem" "$intermediate"
  assert "$cluster: intermediate is a P-384 CA" \
    sh -c "openssl x509 -in '$intermediate' -noout -text | rg -q 'P-384'"

  bao_root token create -no-default-policy -orphan -ttl=30m \
    -policy="downstream-$cluster" -format=json |
    jq -r .auth.client_token >"$token_file"

  as_cluster() {
    bao_with "$token_file" "$@"
  }

  as_cluster write -format=json "$mount/issue/$role" \
    common_name=app.int.lab53.net ttl=24h >"$work/$cluster-issue.json"
  jq -r .data.certificate "$work/$cluster-issue.json" >"$leaf"
  serial=$(jq -r .data.serial_number "$work/$cluster-issue.json")

  assert "$cluster: the policy token issues a certificate" test -s "$leaf"
  assert "$cluster: the leaf verifies through the intermediate to the root" \
    openssl verify -CAfile "$work/root.pem" -untrusted "$intermediate" "$leaf"
  assert "$cluster: the leaf names the AIA, CRL and OCSP URLs" \
    sh -c "openssl x509 -in '$leaf' -noout -text > '$work/leaf.txt' && rg -q 'https://bao.int.lab53.net/v1/$mount/ca' '$work/leaf.txt' && rg -q 'https://bao.int.lab53.net/v1/$mount/crl' '$work/leaf.txt' && rg -q 'https://bao.int.lab53.net/v1/$mount/ocsp' '$work/leaf.txt'"
  openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$work/csr.key" -subj "/CN=csr.int.lab53.net" \
    -out "$work/csr.pem" 2>/dev/null
  assert "$cluster: the policy token signs a CSR" \
    as_cluster write "$mount/sign/$role" csr="$(cat "$work/csr.pem")" ttl=24h
  assert "$cluster: a name with no domain is refused" \
    refuses as_cluster write "$mount/issue/$role" common_name=evil.example.com ttl=24h
  as_cluster write -format=json "$mount/issue/$role" \
    common_name=app.int.lab53.net ttl=9000h >"$work/$cluster-long.json"
  assert "$cluster: a TTL above 2160h is capped at 2160h" \
    jq -e '(.data.expiration - now) <= 2160 * 3600 + 60' "$work/$cluster-long.json"
  assert "$cluster: an IP SAN is refused" \
    refuses as_cluster write "$mount/issue/$role" common_name=app.int.lab53.net ip_sans=10.0.0.1 ttl=24h
  assert "$cluster: the token cannot revoke" \
    refuses as_cluster write "$mount/revoke" serial_number="$serial"
  assert "$cluster: the token cannot read the role" \
    refuses as_cluster read "$mount/roles/$role"
  assert "$cluster: the token cannot write the CRL config" \
    refuses as_cluster write "$mount/config/crl" expiry=1h
  assert "$cluster: the token cannot issue from the other mount" \
    refuses as_cluster write "pki-$other/issue/$other-certs" common_name=app.int.lab53.net
  assert "$cluster: the token cannot read the other cluster's KV" \
    refuses as_cluster kv get "secret/$other/app"
  assert "$cluster: the token reads its own KV" \
    as_cluster kv get "secret/$cluster/app"
  assert "$cluster: the token cannot list mounts" \
    refuses as_cluster read sys/mounts
  assert "$cluster: the token cannot read the auth config" \
    refuses as_cluster read sys/auth

  bao_root write "$mount/revoke" serial_number="$serial" >/dev/null
  bao_root read "$mount/crl/rotate" >/dev/null
  curl -sf --cacert "$bao_ca" "$bao_url/v1/$mount/crl/pem" >"$crl"
  assert "$cluster: the CRL lists the revoked serial" \
    sh -c "openssl crl -in '$crl' -noout -text | tr -d ':' | rg -qi \"$(printf '%s' "$serial" | tr -d ':')\""
  assert "$cluster: the CRL signature verifies" \
    sh -c "openssl crl -in '$crl' -noout -CAfile '$intermediate'"

  assert "$cluster: OCSP answers revoked with a valid signature" \
    sh -c "openssl ocsp -issuer '$intermediate' -cert '$leaf' -url '$bao_url/v1/$mount/ocsp' -CAfile '$work/root.pem' -VAfile '$intermediate' -no_nonce -resp_text 2>&1 | tee '$work/$cluster-ocsp.txt' | rg -q 'Cert Status: revoked'"

  crl_config=$(bao_root read -format=json "$mount/config/crl")
  assert "$cluster: CRL auto rebuild and OCSP are on" \
    sh -c "printf '%s' '$crl_config' | jq -e '.data.auto_rebuild == true and .data.ocsp_disable == false and .data.disable == false'"
done

echo "passed $passed failed $failed"
[ "$failed" -eq 0 ]

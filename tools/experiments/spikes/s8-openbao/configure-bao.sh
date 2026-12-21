set -eu

here=$(cd "$(dirname "$0")" && pwd)
work=${WORK:-/tmp/spike}
ctx=kind-bao-platform
root=$(jq -r .root_token "$work/init.json")
ip=$(docker inspect -f '{{ .NetworkSettings.Networks.kind.IPAddress }}' \
  bao-platform-control-plane)
base="http://$ip:30820/v1"

bao() {
  kubectl --context "$ctx" -n openbao exec -i bao-0 -- \
    env BAO_TOKEN="$root" bao "$@"
}

openssl() {
  docker run --rm --user "$(id -u)" -v "$work:/w" -w /w alpine/openssl "$@"
}

bao secrets enable -path=secret -version=2 kv
for p in downstream-internal downstream-external refresher oidc-pusher; do
  bao policy write "$p" - <"$here/policies/$p.hcl"
done

for c in internal external; do
  bao write "auth/token/roles/downstream-$c" \
    allowed_policies="downstream-$c" orphan=true renewable=false \
    token_no_default_policy=true token_explicit_max_ttl=10m
done

kubectl --context "$ctx" create clusterrolebinding bao-auth-delegator \
  --clusterrole=system:auth-delegator \
  --serviceaccount=openbao:default
bao auth enable kubernetes
bao write auth/kubernetes/config kubernetes_host=https://kubernetes.default.svc:443
bao write auth/kubernetes/role/refresher \
  bound_service_account_names=refresher \
  bound_service_account_namespaces=openbao \
  token_policies=refresher token_ttl=5m

openssl ecparam -name secp384r1 -genkey -noout -out root.key
openssl req -x509 -new -key root.key -sha384 -days 3650 \
  -subj "/CN=lab53 spike root ca/O=lab53" \
  -addext "basicConstraints=critical,CA:TRUE,pathlen:1" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" -out root.crt
cp "$here/pki-ext.cnf" "$work/pki-ext.cnf"

for c in internal external; do
  bao secrets enable -path="pki-$c" pki
  bao secrets tune -max-lease-ttl=43800h \
    -allowed-response-headers=Location \
    -allowed-response-headers=Replay-Nonce \
    -allowed-response-headers=Link "pki-$c"
  bao write -format=json "pki-$c/intermediate/generate/internal" \
    common_name="lab53 $c intermediate ca" key_type=ec key_bits=384 |
    jq -r .data.csr >"$work/$c.csr"
  openssl x509 -req -in "$c.csr" -CA root.crt -CAkey root.key \
    -CAcreateserial -days 1825 -sha384 -extfile pki-ext.cnf -out "$c.crt"
  cat "$work/$c.crt" "$work/root.crt" |
    bao write "pki-$c/intermediate/set-signed" certificate=-
  bao write "pki-$c/config/urls" \
    issuing_certificates="$base/pki-$c/ca" \
    crl_distribution_points="$base/pki-$c/crl" \
    ocsp_servers="$base/pki-$c/ocsp"
  bao write "pki-$c/config/cluster" path="$base/pki-$c" \
    aia_path="$base/pki-$c"
  bao write "pki-$c/config/crl" expiry=72h ocsp_disable=false
done

bao write pki-internal/roles/internal allowed_domains=int.lab53.net \
  allow_subdomains=true key_type=ec key_bits=256 max_ttl=720h \
  no_store=false require_cn=false
bao write pki-external/roles/external allowed_domains=lab53.net \
  allow_subdomains=true key_type=ec key_bits=256 max_ttl=720h \
  no_store=false require_cn=false

bao kv put secret/internal/app password=internal-secret-1
bao kv put secret/external/app password=external-secret-1

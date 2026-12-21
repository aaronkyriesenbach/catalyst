set -u

here=$(cd "$(dirname "$0")" && pwd)
work=${WORK:-/tmp/spike}
plat=kind-bao-platform
down=kind-bao-down
fail=0

pass() { echo "PASS  $1"; }
miss() {
  echo "FAIL  $1"
  fail=1
}

expect() {
  local label=$1 want=$2 got=$3
  if [ "$got" = "$want" ]; then pass "$label"; else miss "$label (got '$got')"; fi
}

kubectl --context "$down" apply -f "$here/downstream/certs.yaml" >/dev/null
kubectl --context "$down" apply -f "$here/downstream/oidc-read.yaml" >/dev/null
kubectl --context "$plat" apply -f "$here/platform/oidc-push.yaml" >/dev/null
root=$(jq -r .root_token "$work/init.json")
kubectl --context "$plat" -n openbao exec bao-0 -- env BAO_TOKEN="$root" \
  bao token create -policy=oidc-pusher -ttl=2h -format=json |
  jq -r .auth.client_token >"$work/pusher.tok"
kubectl --context "$plat" -n openbao create secret generic pusher-bao-token \
  --from-file=token="$work/pusher.tok" --dry-run=client -o yaml |
  kubectl --context "$plat" apply -f - >/dev/null

first=$(kubectl --context "$down" -n bao-token get secret openbao-token \
  -o jsonpath='{.data.token}')
sleep 100

store() {
  kubectl --context "$down" get clustersecretstore "$1" \
    -o jsonpath='{.status.conditions[0].reason}'
}
es() {
  kubectl --context "$down" -n apps get externalsecret "$1" \
    -o jsonpath='{.status.conditions[0].reason}'
}
cert() {
  kubectl --context "$down" -n apps get certificate "$1" \
    -o jsonpath='{.status.conditions[0].status}'
}
val() {
  kubectl --context "$down" -n apps get secret "$1" \
    -o jsonpath="{.data.$2}" | base64 -d
}

expect "vault provider store valid" Valid "$(store bao-vault)"
expect "openBao provider store valid" Valid "$(store bao-openbao)"
expect "kv read via vault provider" SecretSynced "$(es kv-vault)"
expect "kv value" internal-secret-1 "$(val kv-vault password)"
expect "kv read via openBao provider" SecretSynced "$(es kv-openbao)"
expect "other cluster's path is refused" SecretSyncedError "$(es kv-forbidden)"
expect "certificate in role domain issues" True "$(cert ok-internal)"
expect "certificate outside role domain refused" False "$(cert bad-domain)"
expect "other cluster's CA refused" False "$(cert cross-cluster)"
expect "oidc secret pushed to KV and read downstream" demo-secret-v1 \
  "$(val oidc-demo client_secret)"

second=$(kubectl --context "$down" -n bao-token get secret openbao-token \
  -o jsonpath='{.data.token}')
if [ "$first" != "$second" ]; then
  pass "pushed token rotated"
else
  miss "pushed token rotated"
fi

exit "$fail"

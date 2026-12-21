set -u

. "$(dirname "$0")/env.sh"
fail=0
bao_ca_b64=$(base64 -w0 <"$bao_ca")

pass() { echo "PASS  $1"; }
miss() {
  echo "FAIL  $1"
  fail=1
}

expect() {
  local label=$1 want=$2 got=$3
  if [ "$got" = "$want" ]; then pass "$label"; else miss "$label (got '$got')"; fi
}

sealed() {
  bao_pod bao status -format=json 2>/dev/null | jq -r .sealed
}

wait_sealed_is() {
  local want=$1
  for _ in $(seq 1 90); do
    if [ "$(sealed 2>/dev/null)" = "$want" ]; then return 0; fi
    sleep 2
  done
  return 1
}

pod_ready() {
  kubectl --context "$plat" -n openbao get pod openbao-0 \
    -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}'
}

kubectl --context "$down" apply -f "$here/downstream/certs.yaml" >/dev/null
kubectl --context "$down" apply -f "$here/downstream/oidc-read.yaml" >/dev/null
sed "s|__BAO_CA__|$bao_ca_b64|g" "$here/platform/oidc-push.yaml" |
  kubectl --context "$plat" apply -f - >/dev/null
bao_root token create -policy=oidc-pusher -ttl=2h -format=json |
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

expect "listener serves TLS verified by the CA bundle" 200 \
  "$(curl -s -o /dev/null -w '%{http_code}' --cacert "$bao_ca" \
    "$bao_url/v1/sys/health")"
expect "listener refused without the CA bundle" 60 \
  "$(
    curl -s -o /dev/null "$bao_url/v1/sys/health"
    echo $?
  )"
expect "plain http request is rejected by the TLS listener" 400 \
  "$(curl -s -o /dev/null -w '%{http_code}' \
    "http://$platform_ip:$bao_port/v1/sys/health")"
expect "cert-manager issuer trusts the OpenBao CA" True \
  "$(kubectl --context "$down" get clusterissuer bao-internal \
    -o jsonpath='{.status.conditions[0].status}')"
expect "audit device writes to the container output" stdout/ \
  "$(bao_root audit list -format=json | jq -r 'keys[0]')"

pulumi_changes=$(bash "$here/pulumi.sh" preview --json 2>/dev/null |
  jq -r '.changeSummary | del(.same) | length')
expect "pulumi preview shows no changes" 0 "$pulumi_changes"
if bash "$here/idempotence.sh" >/dev/null 2>&1; then
  pass "one policy file change gives exactly one update"
else
  miss "one policy file change gives exactly one update"
fi

jq -n --rawfile r "$work/approle-role-id" --rawfile s "$work/approle-secret-id" \
  '{role_id: ($r | rtrimstr("\n")), secret_id: ($s | rtrimstr("\n"))}' \
  >"$work/approle-login.json"
curl -s --cacert "$bao_ca" -X POST -d @"$work/approle-login.json" \
  "$bao_url/v1/auth/approle/login" >"$work/approle-response.json"
expect "approle login yields a one hour token" 3600 \
  "$(jq -r .auth.lease_duration "$work/approle-response.json")"
expect "approle token carries only the writer policy" pulumi-writer \
  "$(jq -r '.auth.policies | join(",")' "$work/approle-response.json")"
jq -r '"X-Vault-Token: " + .auth.client_token' "$work/approle-response.json" \
  >"$work/approle-header"
approle_status() {
  curl -s -o /dev/null -w '%{http_code}' --cacert "$bao_ca" \
    -H @"$work/approle-header" "$@"
}
expect "approle token writes KV" 200 \
  "$(approle_status -X POST -d '{"data":{"probe":"1"}}' \
    "$bao_url/v1/secret/data/probe/check")"
expect "approle token reads KV" 200 \
  "$(approle_status "$bao_url/v1/secret/data/probe/check")"
expect "approle token cannot list mounts" 403 \
  "$(approle_status "$bao_url/v1/sys/mounts")"
expect "approle token cannot write policies" 403 \
  "$(approle_status -X PUT -d '{"policy":"path \"*\" {capabilities=[\"sudo\"]}"}' \
    "$bao_url/v1/sys/policies/acl/probe")"
expect "approle token cannot read auth config" 403 \
  "$(approle_status "$bao_url/v1/auth/approle/role/pulumi")"
expect "approle token cannot mint tokens" 403 \
  "$(approle_status -X POST -d '{}' "$bao_url/v1/auth/token/create")"
expect "approle token cannot use the PKI mounts" 403 \
  "$(approle_status "$bao_url/v1/pki-internal/config/urls")"
login_outside=$(bao_pod sh -c 'bao write auth/approle/login - 2>&1' \
  <"$work/approle-login.json" 2>/dev/null | rg -c "unauthorized by CIDR restrictions")
expect "approle login from outside the bound CIDR is refused" 1 "$login_outside"

kubectl --context "$plat" -n openbao rollout restart sts/openbao >/dev/null
kubectl --context "$plat" -n openbao rollout status sts/openbao \
  --timeout=240s >/dev/null
expect "hex static seal auto-unseals after a pod restart" false \
  "$(wait_sealed_is false && sealed)"

wrong=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')
kubectl --context "$plat" -n openbao create secret generic openbao-unseal \
  --from-literal=key="$wrong" --dry-run=client -o yaml |
  kubectl --context "$plat" replace -f - >/dev/null
kubectl --context "$plat" -n openbao delete pod openbao-0 --wait=true \
  >/dev/null
kubectl --context "$plat" -n openbao wait --for=condition=PodScheduled \
  pod/openbao-0 --timeout=120s >/dev/null
expect "wrong hex key leaves OpenBao sealed" true \
  "$(wait_sealed_is true && sealed)"
expect "sealed pod is not Ready" False "$(pod_ready)"
wrong_logs=$(kubectl --context "$plat" -n openbao logs openbao-0 |
  rg -c "message authentication failed")
if [ "${wrong_logs:-0}" -gt 0 ]; then
  pass "wrong key is reported as an authentication failure"
else
  miss "wrong key is reported as an authentication failure"
fi

kubectl --context "$plat" -n openbao create secret generic openbao-unseal \
  --from-file=key="$work/unseal.hex" --dry-run=client -o yaml |
  kubectl --context "$plat" replace -f - >/dev/null
kubectl --context "$plat" -n openbao delete pod openbao-0 --wait=true \
  >/dev/null
expect "restoring the key unseals after a restart" false \
  "$(wait_sealed_is false && sealed)"
expect "unsealed pod is Ready" True \
  "$(
    for _ in $(seq 1 30); do
      [ "$(pod_ready)" = True ] && break
      sleep 2
    done
    pod_ready
  )"

exit "$fail"

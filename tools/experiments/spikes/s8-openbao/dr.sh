set -eu

work=${WORK:-/tmp/spike}
plat=kind-bao-platform
k="kubectl --context $plat -n openbao"
root=$(jq -r .root_token "$work/init.json")

bao() {
  $k exec -i bao-0 -- env BAO_TOKEN="$1" bao "${@:2}"
}

bao "$root" operator raft snapshot save /tmp/dr.snap
$k cp bao-0:/tmp/dr.snap "$work/dr.snap"
ls -l "$work/dr.snap"

$k scale sts/bao --replicas=0
$k wait --for=delete pod/bao-0 --timeout=120s
$k delete pvc data-bao-0
$k scale sts/bao --replicas=1
$k wait --for=condition=ready pod/bao-0 --timeout=120s
sleep 5

bao "" status | grep -E "Initialized|Sealed" || true
$k exec bao-0 -- bao operator init -recovery-shares=1 \
  -recovery-threshold=1 -format=json >"$work/init2.json"
new=$(jq -r .root_token "$work/init2.json")
echo "fresh instance initialised, new root token differs: $([ "$new" != "$root" ] && echo yes)"

$k cp "$work/dr.snap" bao-0:/tmp/dr.snap
bao "$new" operator raft snapshot restore -force /tmp/dr.snap
sleep 5

bao "$root" status | grep -E "Initialized|Sealed"
bao "$root" kv get -field=password secret/internal/app
bao "$root" read -field=issuer_name pki-internal/issuer/default || true
bao "$root" list pki-internal/issuers
bao "$root" read -format=json auth/kubernetes/role/refresher |
  jq -r .data.token_policies[0]
bao "$new" status >/dev/null 2>&1 || true
echo "new root token after restore:"
bao "$new" token lookup 2>&1 | head -2 || true

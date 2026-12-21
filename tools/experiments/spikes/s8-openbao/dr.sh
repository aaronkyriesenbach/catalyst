set -eu

. "$(dirname "$0")/env.sh"
k="kubectl --context $plat -n openbao"
root=$(jq -r .root_token "$work/init.json")

bao() {
  $k exec -i openbao-0 -- env BAO_TOKEN="$1" bao "${@:2}"
}

bao "$root" operator raft snapshot save /tmp/dr.snap
$k cp openbao-0:/tmp/dr.snap "$work/dr.snap"
ls -l "$work/dr.snap"

$k scale sts/openbao --replicas=0
$k wait --for=delete pod/openbao-0 --timeout=120s
$k delete pvc data-openbao-0
$k scale sts/openbao --replicas=1
$k wait --for=condition=PodScheduled pod/openbao-0 --timeout=120s
sleep 15

bao "" status | rg -i "Initialized|Sealed" || true
$k exec openbao-0 -- bao operator init -recovery-shares=1 \
  -recovery-threshold=1 -format=json >"$work/init2.json"
new=$(jq -r .root_token "$work/init2.json")
echo "fresh instance initialised, new root token differs: $([ "$new" != "$root" ] && echo yes)"

$k cp "$work/dr.snap" openbao-0:/tmp/dr.snap
bao "$new" operator raft snapshot restore -force /tmp/dr.snap
sleep 10

bao "$root" status | rg -i "Initialized|Sealed"
bao "$root" kv get -field=password secret/internal/app
bao "$root" list pki-internal/issuers
bao "$root" read -format=json auth/kubernetes/role/refresher |
  jq -r .data.token_policies[0]
echo "new root token after restore:"
bao "$new" token lookup 2>&1 | head -2 || true

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
spike=$(cd "$here/.." && pwd)
repo=$(cd "$here/../../../../.." && pwd)
work=${WORK:-$HOME/.cache/catalyst-agent/p5-1-rig}
umask 077
mkdir -p "$work"
chmod 700 "$work"
cluster=bao-pki
ctx=kind-$cluster
chart_version=0.30.9
net='{{ .NetworkSettings.Networks.kind.IPAddress }}'
node_ip=$(docker inspect -f "$net" "$cluster-control-plane" 2>/dev/null || true)
bao_port=30820
bao_url="https://$node_ip:$bao_port"
bao_ca="$work/bao-ca.pem"

pulumi_env() {
  mkdir -p "$work/pulumi-state"
  export PULUMI_BACKEND_URL="file://$work/pulumi-state"
  export PULUMI_CONFIG_PASSPHRASE=""
  export VAULT_ADDR="$bao_url"
  export VAULT_CACERT="$bao_ca"
}

bao_pod() {
  kubectl --context "$ctx" -n openbao exec -i openbao-0 -- "$@"
}

bao_with() {
  local token_file=$1
  shift
  kubectl --context "$ctx" -n openbao exec -i openbao-0 -- \
    sh -c 'read -r BAO_TOKEN; export BAO_TOKEN; exec bao "$@"' sh "$@" \
    <"$token_file"
}

root_token_file() {
  jq -r .root_token "$work/init.json" >"$work/root-token"
  echo "$work/root-token"
}

bao_root() {
  bao_with "$(root_token_file)" "$@"
}

bao_policy_write() {
  local name=$1 file=$2
  {
    cat "$(root_token_file)"
    cat "$file"
  } | kubectl --context "$ctx" -n openbao exec -i openbao-0 -- \
    sh -c 'read -r BAO_TOKEN; export BAO_TOKEN; exec bao policy write "$1" -' sh "$name"
}

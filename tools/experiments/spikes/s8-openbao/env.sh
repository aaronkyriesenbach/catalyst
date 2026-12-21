here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
work=${WORK:-$HOME/.cache/catalyst-agent/s8-openbao}
umask 077
mkdir -p "$work"
chmod 700 "$work"
plat=kind-bao-platform
down=kind-bao-down
chart_version=0.30.9
net='{{ .NetworkSettings.Networks.kind.IPAddress }}'
platform_ip=$(docker inspect -f "$net" bao-platform-control-plane 2>/dev/null || true)
down_ip=$(docker inspect -f "$net" bao-down-control-plane 2>/dev/null || true)
bao_port=30820
bao_url="https://$platform_ip:$bao_port"
bao_ca="$work/bao-ca.pem"

pulumi_env() {
  mkdir -p "$work/pulumi-state"
  export PULUMI_BACKEND_URL="file://$work/pulumi-state"
  export PULUMI_CONFIG_PASSPHRASE=""
  export VAULT_ADDR="$bao_url"
  export VAULT_CACERT="$bao_ca"
}

bao_pod() {
  kubectl --context "$plat" -n openbao exec -i openbao-0 -- "$@"
}

bao_root() {
  local root
  root=$(jq -r .root_token "$work/init.json")
  bao_pod env BAO_TOKEN="$root" bao "$@"
}

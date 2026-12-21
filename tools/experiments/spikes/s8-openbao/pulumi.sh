set -eu

. "$(dirname "$0")/env.sh"
pulumi_env

subnet=$(kubectl --context "$plat" get nodes \
  -o jsonpath='{.items[0].spec.podCIDR}')

cd "$here/pulumi"
pulumi stack select rig 2>/dev/null || pulumi stack init rig >/dev/null
pulumi config set baseUrl "$bao_url" >/dev/null
pulumi config set --path 'pulumiSecretIdBoundCidrs[0]' "$subnet" >/dev/null
pulumi config set --path 'pulumiTokenBoundCidrs[0]' "$subnet" >/dev/null
pulumi config set downstreamTokenExplicitMaxTtlSeconds 600 >/dev/null

root=$(jq -r .root_token "$work/init.json")
VAULT_TOKEN="$root" pulumi "$@"

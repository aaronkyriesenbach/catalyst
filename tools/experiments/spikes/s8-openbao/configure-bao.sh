set -eu

. "$(dirname "$0")/env.sh"

bash "$here/pulumi.sh" up --yes --skip-preview

bao_root kv put secret/internal/app password=internal-secret-1 >/dev/null
bao_root kv put secret/external/app password=external-secret-1 >/dev/null

bao_root read -field=role_id auth/approle/role/pulumi/role-id \
  >"$work/approle-role-id"
bao_root write -f -field=secret_id auth/approle/role/pulumi/secret-id \
  >"$work/approle-secret-id"

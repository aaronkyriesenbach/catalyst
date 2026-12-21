set -eu

config_directory=${CATALYST_AGENT_CONFIG:-$HOME/.config/catalyst-agent}

abort() {
  echo "openbao-pulumi.sh: $1" >&2
  exit 1
}

[ "$#" -ge 2 ] || abort "usage: openbao-pulumi.sh <project directory> <pulumi arguments>"

project=$1
shift

[ -d "$project" ] || abort "$project is not a directory"

VAULT_ADDR=${OPENBAO_ADDR:-https://bao.int.lab53.net}

case "$VAULT_ADDR" in
  https://*) ;;
  *) abort "OPENBAO_ADDR must be an https:// URL" ;;
esac

export VAULT_ADDR

if [ -n "${OPENBAO_ROOT_TOKEN:-}" ]; then
  VAULT_TOKEN=$OPENBAO_ROOT_TOKEN
else
  role_id_file=$config_directory/openbao-approle-role-id
  secret_id_file=$config_directory/openbao-approle-secret-id

  [ -r "$role_id_file" ] || abort "cannot read $role_id_file"
  [ -r "$secret_id_file" ] || abort "cannot read $secret_id_file"

  login=$(
    jq -n \
      --rawfile role_id "$role_id_file" \
      --rawfile secret_id "$secret_id_file" \
      '{role_id: ($role_id | rtrimstr("\n")), secret_id: ($secret_id | rtrimstr("\n"))}' |
      curl -sf -X POST --data @- "$VAULT_ADDR/v1/auth/approle/login"
  ) || abort "the AppRole login failed (expired secret ID, wrong address or untrusted certificate)"

  VAULT_TOKEN=$(printf '%s' "$login" | jq -r '.auth.client_token // empty') ||
    abort "the AppRole login response was not JSON"
fi

[ -n "$VAULT_TOKEN" ] || abort "no OpenBao token: the AppRole login returned none"

export VAULT_TOKEN
unset OPENBAO_ROOT_TOKEN

cd "$project"
exec pulumi "$@"

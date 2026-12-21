set -eu

here=$(cd "$(dirname "$0")" && pwd)
config_directory=${CATALYST_AGENT_CONFIG:-$HOME/.config/catalyst-agent}

export VAULT_ADDR=${OPENBAO_ADDR:-https://bao.int.lab53.net}

if [ -n "${OPENBAO_ROOT_TOKEN:-}" ]; then
  VAULT_TOKEN=$OPENBAO_ROOT_TOKEN
else
  VAULT_TOKEN=$(
    jq -n \
      --rawfile role_id "$config_directory/openbao-approle-role-id" \
      --rawfile secret_id "$config_directory/openbao-approle-secret-id" \
      '{role_id: ($role_id | rtrimstr("\n")), secret_id: ($secret_id | rtrimstr("\n"))}' |
      curl -sf -X POST --data @- "$VAULT_ADDR/v1/auth/approle/login" |
      jq -r .auth.client_token
  )
fi

export VAULT_TOKEN
unset OPENBAO_ROOT_TOKEN

cd "$here"
exec pulumi "$@"

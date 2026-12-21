set -eu

here=$(cd "$(dirname "$0")" && pwd)
profile=${AGENT_PROFILE:-catalyst-agent}
credentials=${AWS_SHARED_CREDENTIALS_FILE:-$HOME/.aws/credentials}
envdir=$HOME/.config/catalyst-agent

if [ -f "$credentials" ] && grep -q "^\[$profile\]" "$credentials"; then
  echo "profile $profile already exists in $credentials; remove it first" >&2
  exit 1
fi

cd "$here"
key_id=$(pulumi stack output agentAccessKeyId -s prod)
secret=$(pulumi stack output agentSecretAccessKey --show-secrets -s prod)

umask 077
mkdir -p "$(dirname "$credentials")" "$envdir"
touch "$credentials"
printf '\n[%s]\naws_access_key_id = %s\naws_secret_access_key = %s\n' \
  "$profile" "$key_id" "$secret" >>"$credentials"
printf 'export AWS_PROFILE=%s\nexport AWS_REGION=us-east-1\n' "$profile" \
  >"$envdir/env"
chmod 600 "$credentials" "$envdir/env"

echo "wrote profile $profile; use: . $envdir/env"

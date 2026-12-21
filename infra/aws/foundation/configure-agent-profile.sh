#!/bin/sh
set -eu

here=$(cd "$(dirname "$0")" && pwd)
profile=${AGENT_PROFILE:-catalyst-agent}
credentials=${AWS_SHARED_CREDENTIALS_FILE:-$HOME/.aws/credentials}
config=${AWS_CONFIG_FILE:-$HOME/.aws/config}
envdir=$HOME/.config/catalyst-agent

if [ -f "$credentials" ] &&
  grep -Eq "^[[:space:]]*\[$profile\]" "$credentials"; then
  echo "profile $profile already exists in $credentials; remove it first" >&2
  exit 1
fi
if [ -f "$config" ] &&
  grep -Eq "^[[:space:]]*\[profile $profile\]" "$config"; then
  echo "profile $profile already exists in $config; remove it first" >&2
  exit 1
fi

cd "$here"
key_id=$(pulumi stack output agentAccessKeyId -s prod)
secret=$(pulumi stack output agentSecretAccessKey --show-secrets -s prod)
if [ -z "$key_id" ] || [ -z "$secret" ]; then
  echo "empty access key or secret from the stack outputs" >&2
  exit 1
fi

umask 077
mkdir -p "$(dirname "$credentials")" "$envdir"
tmp=$(mktemp "$credentials.XXXXXX")
trap 'rm -f "$tmp"' EXIT
if [ -f "$credentials" ]; then
  cat "$credentials" >"$tmp"
fi
printf '\n[%s]\naws_access_key_id = %s\naws_secret_access_key = %s\n' \
  "$profile" "$key_id" "$secret" >>"$tmp"
chmod 600 "$tmp"
mv "$tmp" "$credentials"

printf 'export AWS_PROFILE=%s\nexport AWS_REGION=us-east-1\n' "$profile" \
  >"$envdir/env"
chmod 600 "$envdir/env"

echo "wrote profile $profile; use: . $envdir/env"

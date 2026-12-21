set -eu

. "$(dirname "$0")/env.sh"

policy="$here/policies/refresher.hcl"
backup="$work/refresher.hcl.orig"
cp "$policy" "$backup"
restore() { cp "$backup" "$policy"; }
trap restore EXIT

printf '\npath "auth/token/lookup-self" {\n  capabilities = ["read"]\n}\n' \
  >>"$policy"

summary=$(bash "$here/pulumi.sh" preview --json 2>/dev/null |
  jq -c '.changeSummary | del(.same)')
echo "change summary: $summary"
[ "$summary" = '{"update":1}' ]

#!/bin/sh
set -eu

snapshot_dir="${SNAPSHOT_DIR:?}"
keep="${SNAPSHOT_KEEP:?}"
role="${BAO_ROLE:?}"
jwt_path="${SERVICE_ACCOUNT_TOKEN_PATH:?}"

status=failed

push_heartbeat() {
  success="$1"
  if [ -z "${GATUS_TOKEN:-}" ]; then
    echo "no heartbeat token, skipping heartbeat"
    return 0
  fi
  query="success=${success}"
  if [ "$success" = false ]; then
    query="${query}&error=snapshot%20failed"
  fi
  wget -q -O /dev/null -T 10 \
    --header "Authorization: Bearer ${GATUS_TOKEN}" \
    --post-data '' \
    "${GATUS_URL}/api/v1/endpoints/${GATUS_ENDPOINT_KEY}/external?${query}" ||
    echo "heartbeat push failed" >&2
}

finish() {
  code=$?
  if [ "$status" = ok ]; then
    push_heartbeat true
  else
    push_heartbeat false
  fi
  exit "$code"
}
trap finish EXIT

mkdir -p "$snapshot_dir"

token="$(bao write -field=token auth/kubernetes/login "role=${role}" "jwt=@${jwt_path}")"

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
final="${snapshot_dir}/openbao-${timestamp}.snap"
partial="${final}.partial"

BAO_TOKEN="$token" bao operator raft snapshot save "$partial"
[ -s "$partial" ]
mv "$partial" "$final"
echo "saved $(basename "$final") ($(stat -c %s "$final") bytes)"

BAO_TOKEN="$token" bao token revoke -self || echo "token revoke failed" >&2

printf '%s\n' "$(basename "$final")" >"${snapshot_dir}/latest.tmp"
mv "${snapshot_dir}/latest.tmp" "${snapshot_dir}/latest"

find "$snapshot_dir" -name 'openbao-*.snap.partial' -mmin +1440 -exec rm -f {} +

find "$snapshot_dir" -maxdepth 1 -name 'openbao-*.snap' | sort -r |
  tail -n "+$((keep + 1))" |
  while read -r old; do
    rm -f "$old"
    echo "pruned $(basename "$old")"
  done

status=ok

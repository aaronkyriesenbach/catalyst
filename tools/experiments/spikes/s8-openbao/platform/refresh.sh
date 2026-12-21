set -eu

api() {
  curl -sf --cacert "$BAO_CACERT" "$@"
}

jwt=$(cat /var/run/secrets/kubernetes.io/serviceaccount/token)
login=$(api -X POST "$BAO_ADDR/v1/auth/kubernetes/login" \
  -d "{\"role\":\"refresher\",\"jwt\":\"$jwt\"}")
client=$(echo "$login" | jq -r .auth.client_token)

for cluster in $CLUSTERS; do
  body=$(jq -n --arg p "downstream-$cluster" --arg t "$TOKEN_TTL" \
    '{policies: [$p], ttl: $t, display_name: $p}')
  resp=$(api -X POST -H "X-Vault-Token: $client" \
    "$BAO_ADDR/v1/auth/token/create/downstream-$cluster" -d "$body")
  token=$(echo "$resp" | jq -r .auth.client_token)
  kubectl -n openbao create secret generic "openbao-token-$cluster" \
    --from-literal=token="$token" --dry-run=client -o yaml |
    kubectl apply -f -
done

api -X POST -H "X-Vault-Token: $client" \
  "$BAO_ADDR/v1/auth/token/revoke-self" >/dev/null

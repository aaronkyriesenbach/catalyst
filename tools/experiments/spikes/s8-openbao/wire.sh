set -eu

here=$(cd "$(dirname "$0")" && pwd)
work=${WORK:-/tmp/spike}
plat=kind-bao-platform
down=kind-bao-down
root=$(jq -r .root_token "$work/init.json")
net='{{ .NetworkSettings.Networks.kind.IPAddress }}'
platform_ip=$(docker inspect -f "$net" bao-platform-control-plane)
down_ip=$(docker inspect -f "$net" bao-down-control-plane)

for ctx in "$plat" "$down"; do
  kubectl --context "$ctx" -n external-secrets rollout status \
    deploy/external-secrets-webhook --timeout=180s
done
kubectl --context "$down" -n cert-manager rollout status \
  deploy/cert-manager-webhook --timeout=180s

kubectl --context "$down" apply -f "$here/downstream/receiver.yaml"
sleep 3
pusher=$(kubectl --context "$down" -n bao-token get secret pusher-token \
  -o jsonpath='{.data.token}' | base64 -d)
down_ca=$(kubectl --context "$down" -n bao-token get secret pusher-token \
  -o jsonpath='{.data.ca\.crt}')

kubectl --context "$plat" -n openbao create secret generic pusher-token \
  --from-literal=token="$pusher" --dry-run=client -o yaml |
  kubectl --context "$plat" apply -f -

kubectl --context "$plat" -n openbao create configmap refresher-script \
  --from-file=refresh.sh="$here/platform/refresh.sh" \
  --dry-run=client -o yaml | kubectl --context "$plat" apply -f -

sed -e "s|__DOWN_IP__|$down_ip|g" -e "s|__DOWN_CA__|$down_ca|g" \
  "$here/platform/stores.yaml" | kubectl --context "$plat" apply -f -
kubectl --context "$plat" apply -f "$here/platform/refresher.yaml"
kubectl --context "$plat" apply -f "$here/platform/push.yaml"

kubectl --context "$plat" -n openbao create job \
  --from=cronjob/refresher refresher-first
kubectl --context "$plat" -n openbao wait --for=condition=complete \
  job/refresher-first --timeout=120s

kubectl --context "$plat" exec -n openbao -i bao-0 -- \
  env BAO_TOKEN="$root" bao write auth/kubernetes/role/eso-platform \
  bound_service_account_names=external-secrets \
  bound_service_account_namespaces=external-secrets \
  token_policies=oidc-pusher token_ttl=10m

until kubectl --context "$down" -n bao-token get secret openbao-token \
  >/dev/null 2>&1; do sleep 2; done

sed "s|__PLATFORM_IP__|$platform_ip|g" "$here/downstream/consumers.yaml" |
  kubectl --context "$down" apply -f -

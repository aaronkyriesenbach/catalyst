set -eu

. "$(dirname "$0")/env.sh"

rm -rf "${work:?}"/*
kind create cluster --name "$cluster" --wait 180s
. "$here/env.sh"

helm upgrade --install cert-manager \
  oci://quay.io/jetstack/charts/cert-manager --version v1.22.0 \
  -n cert-manager --create-namespace --kube-context "$ctx" \
  --set crds.enabled=true --wait --timeout 5m

kubectl --context "$ctx" create namespace openbao
od -An -tx1 -N32 /dev/urandom | tr -d ' \n' >"$work/unseal.hex"
kubectl --context "$ctx" -n openbao create secret generic openbao-unseal \
  --from-file=key="$work/unseal.hex"

sed "s|__NODE_IP__|$node_ip|g" "$spike/platform/tls.yaml" |
  kubectl --context "$ctx" apply -f -
kubectl --context "$ctx" -n openbao wait --for=condition=Ready \
  certificate/openbao-tls --timeout=180s
kubectl --context "$ctx" -n openbao get secret openbao-tls \
  -o jsonpath='{.data.ca\.crt}' | base64 -d >"$bao_ca"

helm repo add openbao https://openbao.github.io/openbao-helm >/dev/null
helm repo update openbao >/dev/null
helm upgrade --install openbao openbao/openbao --version "$chart_version" \
  -n openbao -f "$spike/platform/chart-values.yaml" --kube-context "$ctx" \
  --wait --timeout 5m
kubectl --context "$ctx" apply -f "$spike/platform/rig-nodeport.yaml"
sleep 5

bao_pod bao operator init -recovery-shares=1 -recovery-threshold=1 \
  -format=json >"$work/init.json"
sleep 5

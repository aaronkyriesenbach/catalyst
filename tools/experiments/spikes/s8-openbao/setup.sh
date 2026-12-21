set -eu

. "$(dirname "$0")/env.sh"

rm -rf "$work/pulumi-state" "$here/pulumi/Pulumi.rig.yaml"

kind create cluster --name bao-platform --wait 180s
kind create cluster --name bao-down --wait 180s
. "$here/env.sh"

helm repo add external-secrets https://charts.external-secrets.io >/dev/null
helm repo add openbao https://openbao.github.io/openbao-helm >/dev/null
helm repo update external-secrets openbao >/dev/null
for ctx in "$plat" "$down"; do
  helm upgrade --install external-secrets external-secrets/external-secrets \
    --version 2.15.0 -n external-secrets --create-namespace \
    --kube-context "$ctx" --wait --timeout 5m
  helm upgrade --install cert-manager \
    oci://quay.io/jetstack/charts/cert-manager --version v1.22.0 \
    -n cert-manager --create-namespace --kube-context "$ctx" \
    --set crds.enabled=true --wait --timeout 5m
done

kubectl --context "$plat" create namespace openbao
od -An -tx1 -N32 /dev/urandom | tr -d ' \n' >"$work/unseal.hex"
kubectl --context "$plat" -n openbao create secret generic openbao-unseal \
  --from-file=key="$work/unseal.hex"

sed "s|__NODE_IP__|$platform_ip|g" "$here/platform/tls.yaml" |
  kubectl --context "$plat" apply -f -
kubectl --context "$plat" -n openbao wait --for=condition=Ready \
  certificate/openbao-tls --timeout=180s
kubectl --context "$plat" -n openbao get secret openbao-tls \
  -o jsonpath='{.data.ca\.crt}' | base64 -d >"$bao_ca"
kubectl --context "$plat" -n openbao create configmap bao-ca \
  --from-file=ca.crt="$bao_ca"

helm upgrade --install openbao openbao/openbao --version "$chart_version" \
  -n openbao -f "$here/platform/chart-values.yaml" --kube-context "$plat" \
  --wait --timeout 5m
kubectl --context "$plat" apply -f "$here/platform/rig-nodeport.yaml"
sleep 5

bao_pod bao operator init -recovery-shares=1 -recovery-threshold=1 \
  -format=json >"$work/init.json"
sleep 5

bash "$here/configure-bao.sh"
bash "$here/wire.sh"

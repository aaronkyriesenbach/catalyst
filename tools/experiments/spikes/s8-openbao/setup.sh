set -eu

here=$(cd "$(dirname "$0")" && pwd)
work=${WORK:-/tmp/spike}
plat=kind-bao-platform
down=kind-bao-down
mkdir -p "$work"

kind create cluster --name bao-platform --wait 180s
kind create cluster --name bao-down --wait 180s

helm repo add external-secrets https://charts.external-secrets.io >/dev/null
helm repo update external-secrets >/dev/null
for ctx in "$plat" "$down"; do
  helm upgrade --install external-secrets external-secrets/external-secrets \
    --version 2.15.0 -n external-secrets --create-namespace \
    --kube-context "$ctx" --wait --timeout 5m
done
helm upgrade --install cert-manager \
  oci://quay.io/jetstack/charts/cert-manager --version v1.22.0 \
  -n cert-manager --create-namespace --kube-context "$down" \
  --set crds.enabled=true --wait --timeout 5m

kubectl --context "$plat" create namespace openbao
head -c 32 /dev/urandom >"$work/unseal.key"
kubectl --context "$plat" -n openbao create secret generic bao-seal \
  --from-file=unseal.key="$work/unseal.key"
kubectl --context "$plat" apply -f "$here/platform/bao.yaml"
kubectl --context "$plat" -n openbao rollout status sts/bao --timeout=240s
sleep 5

kubectl --context "$plat" -n openbao exec bao-0 -- bao operator init \
  -recovery-shares=1 -recovery-threshold=1 -format=json >"$work/init.json"

bash "$here/configure-bao.sh"
bash "$here/wire.sh"

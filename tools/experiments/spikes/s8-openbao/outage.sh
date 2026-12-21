set -eu

plat=kind-bao-platform
down=kind-bao-down
limit=${LIMIT:-420}

kubectl --context "$plat" -n openbao patch cronjob refresher \
  -p '{"spec":{"suspend":true}}' >/dev/null
start=$(date +%s)
echo "refresher suspended at +0s"

stage=up
for _ in $(seq 1 $((limit / 5))); do
  sleep 5
  now=$(($(date +%s) - start))
  store=$(kubectl --context "$down" get clustersecretstore bao-vault \
    -o jsonpath='{.status.conditions[0].reason}')
  es=$(kubectl --context "$down" -n apps get externalsecret kv-vault \
    -o jsonpath='{.status.conditions[0].reason}')
  echo "+${now}s store=$store externalsecret=$es"
  if [ "$es" != "SecretSynced" ] && [ "$stage" = "up" ]; then
    stage=down
    echo "first failure at +${now}s"
    break
  fi
done

echo "target secret during outage: $(kubectl --context "$down" -n apps \
  get secret kv-vault -o jsonpath='{.data.password}' | base64 -d)"

kubectl --context "$down" -n apps delete certificate outage-cert \
  --ignore-not-found >/dev/null
kubectl --context "$down" apply -f - >/dev/null <<EOF
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: outage-cert
  namespace: apps
spec:
  secretName: outage-cert
  dnsNames: ["outage.int.lab53.net"]
  privateKey:
    algorithm: ECDSA
    size: 256
  issuerRef:
    name: bao-internal
    kind: ClusterIssuer
EOF
sleep 25
echo "new cert during outage:"
kubectl --context "$down" -n apps get certificate outage-cert --no-headers
kubectl --context "$down" -n apps get certificate ok-internal --no-headers

kubectl --context "$plat" -n openbao patch cronjob refresher \
  -p '{"spec":{"suspend":false}}' >/dev/null
resume=$(date +%s)
echo "refresher resumed"
for _ in $(seq 1 40); do
  sleep 5
  now=$(($(date +%s) - resume))
  es=$(kubectl --context "$down" -n apps get externalsecret kv-vault \
    -o jsonpath='{.status.conditions[0].reason}')
  echo "resume +${now}s externalsecret=$es"
  if [ "$es" = "SecretSynced" ]; then
    echo "recovered at resume +${now}s"
    break
  fi
done

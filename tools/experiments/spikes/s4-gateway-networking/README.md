# S4: Gateway networking

Results: `docs/platform-spikes/s4-gateway-networking.md`. The cluster templates are in `tools/experiments/spikes/s1-irsa/cluster/`.

```sh
export KUBECONFIG=<spike-plat kubeconfig>
helm upgrade --install cert-manager oci://quay.io/jetstack/charts/cert-manager --version v1.21.3 \
  -n cert-manager --create-namespace --set crds.enabled=true \
  --set config.apiVersion=controller.config.cert-manager.io/v1alpha1 \
  --set config.kind=ControllerConfiguration --set config.enableGatewayAPI=true
helm upgrade --install trust-manager oci://quay.io/jetstack/charts/trust-manager --version v0.26.0 -n cert-manager
kubectl apply -f pki.yaml -f lb.yaml
kubectl apply -f gateways.yaml
helm upgrade --install external-dns-spike external-dns/external-dns --version 1.24.0 -n external-dns --create-namespace \
  --set provider.name=inmemory --set 'sources={gateway-httproute}' --set 'extraArgs={--inmemory-zone=spike.test}' \
  --set interval=15s --set logLevel=debug --set 'domainFilters={spike.test}' --set policy=sync \
  --set registry=txt --set txtOwnerId=spike-plat
```

Failover test: run a continuous `curl` against the VIP from a pod in `spike-wl`, then run a privileged host-network `nicolaka/netshoot` pod on the announcing node with `iptables -I INPUT 1 -i eth0 -j DROP; iptables -I OUTPUT 1 -o eth0 -j DROP`, sleep 75 s and delete both rules. Compare the probe log with `kubectl -n kube-system get lease cilium-l2announce-gateway-cilium-gateway-internal`.

# S5: zot on the platform and pull-through

Results: `docs/platform-spikes/s5-zot-mirror.md`. S4 has the Gateway and CA this spike uses; the `spike-plat` template is in `tools/experiments/spikes/s1-irsa/cluster/`.

```sh
kubectl create ns zot
kubectl -n zot create configmap zot-config --from-file=config.json=zot-config.json
kubectl apply -f zot.yaml
kubectl apply -f crane.yaml
```

`zot-config.json` is a copy of `clusters/cluster0/apps/zot/config.json`. `spike-wl-template.yaml` is an Omni template that adds `registry-mirrors.yaml` as a cluster patch and a worker machine set; it needs `cilium.yaml`, `gateway-api-crds.yaml` and `cilium-cni.yaml` next to it. The mirror patch embeds the throwaway CA of the spike and a fixed VIP. Test pulls with ordinary pods and read zot's logs (`kubectl -n zot logs deploy/zot`); the interesting lines have `?ns=<registry>` in the path.

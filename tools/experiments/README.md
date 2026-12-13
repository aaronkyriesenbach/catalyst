# Experiment rigs

Reference material from the Omni and Flux bootstrap research (`docs/flux-omni-bootstrap.md`, `docs/rendering-spike.md`). These are not production code: nothing imports them and they are rerun by hand.

| Path                                  | What it is                                                                                                                                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ownertest/omni-cluster.yaml`         | An Omni cluster template where Omni owns Cilium, flux-operator and the `FluxInstance` through `kubernetes.manifests` in `full` mode. The target shape for new clusters.                      |
| `cnitest/`                            | The same idea with `one-time` manifests, plus `cilium-cni.yaml`, the shared control-plane patch (kube-proxy off, Flannel deleted, control-plane taint removed) and a minimal `FluxInstance`. |
| `cilium/cilium-bootstrap-values.yaml` | Helm values for the bootstrap Cilium (kube-proxy replacement, KubePrism, WireGuard, L2 announcements).                                                                                       |
| `gwtest/`                             | The Cilium Gateway test rig: a stand-in for authentik's Envoy `ext_authz` endpoint, an httpbin backend, an `ExternalAuth` route, and the two-filter case.                                    |

The templates expect two generated files next to them, which are not committed:

```sh
helm template cilium cilium/cilium --version 1.20.4 -n kube-system \
  -f tools/experiments/cilium/cilium-bootstrap-values.yaml \
  --api-versions gateway.networking.k8s.io/v1/GatewayClass > cilium.yaml
helm template flux-operator oci://ghcr.io/controlplaneio-fluxcd/charts/flux-operator \
  --version 0.65.0 -n flux-system --include-crds > flux-operator.yaml
```

Without `--api-versions`, `helm template` does not render the Cilium `GatewayClass`. Add `--set gatewayAPI.enabled=true` and the Gateway API experimental CRDs when the cluster needs Gateway API.

The Flux renderer prototype, the shared-app factory, the placeholder `platform` and `internal` clusters and the first Omni generator (a Talos inline-manifest variant that the Omni manifests approach replaced) are only in the tag `archive/flux-exp-code`: `git show archive/flux-exp-code:tools/experiments/flux-render.ts`.

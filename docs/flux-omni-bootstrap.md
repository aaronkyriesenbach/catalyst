# Omni-created clusters bootstrapped with Flux: what was tested

Status: research, verified by experiment on Omni v1.13.3 / Talos v1.14.5 / Kubernetes v1.37.3 / Flux v2.10.2 (flux-operator v0.65.0) / Cilium 1.20.4, 2026-12-13. "Tested" means it ran on a real Omni-managed cluster; "untested" means read from docs only.

Throwaway artifacts: `tools/experiments/` (Flux renderer prototype, final bootstrap template and generator in `plat2/`). The experiment clusters (`fluxtest`, `plattest`, `plat2`) and the AWS IAM objects used for the IRSA test were deleted; `sandbox` was not touched.

## Verdict

The whole chain works with no manual step: `omnictl cluster template sync` creates three Talos control-plane VMs, Talos applies Cilium, flux-operator and a `FluxInstance` from inline manifests, Flux pulls this repo and reconciles it, and Flux then takes over Cilium and flux-operator as Helm releases. `plat2` reached all-Ready about four minutes after the nodes joined (about nine minutes from `sync`), with zero `kubectl` interventions.

The one piece that does not carry over unchanged is rendering. Flux has no plugin system, so the Bun renderer must run in CI and Flux must read its output.

## The tested design

```text
omnictl cluster template sync            (git: clusters/<name>/omni-cluster.yaml + generated patches)
  -> Omni creates VMs, Talos boots
  -> Talos applies inline manifests: cilium, flux-operator, FluxInstance
  -> FluxInstance sync -> GitRepository (this repo, public, no credentials)
  -> Kustomizations + HelmReleases -> everything else
  -> HelmReleases "cilium" and "flux-operator" adopt the bootstrap objects
```

### Omni template (all tested)

Cluster-wide patch (`network.yaml`), applies to every machine:

```yaml
apiVersion: v1alpha1
kind: KubeNetworkConfig
podSubnets: [10.70.0.0/16]
serviceSubnets: [10.71.0.0/16]
---
apiVersion: v1alpha1
kind: KubeServiceAccountConfig
issuer:
  issuerURL: https://oidc.lab53.net/plat2
```

Control-plane patch (`controlplane.yaml`), on the `ControlPlane` section of the template:

```yaml
apiVersion: v1alpha1
kind: KubeProxyConfig
enabled: false
---
apiVersion: v1alpha1
kind: KubeFlannelCNIConfig
$patch: delete
---
apiVersion: v1alpha1
kind: KubeNodeConfig
taints:
  node-role.kubernetes.io/control-plane:
    $patch: delete
labels:
  node.kubernetes.io/exclude-from-external-load-balancers:
    $patch: delete
---
apiVersion: v1alpha1
kind: KubeInlineManifestConfig
name: 01-cilium
manifest: |
  ...helm template output...
```

(plus `02-flux-operator` and `03-flux-instance`). `tools/experiments/plat2/gen.ts` writes these.

### Why the details matter (each was hit while testing)

- **Talos 1.14 does not accept the legacy fields next to Omni's generated config.** Omni emits the new documents (`KubeNetworkConfig`, `KubeNodeConfig`, `KubeFlannelCNIConfig`, ...). A patch using `cluster.network`, `cluster.proxy`, `cluster.allowSchedulingOnControlPlanes` is rejected with "already set in the v1alpha1 config". `cluster.inlineManifests` happened to work in the first experiment, but the new `KubeInlineManifestConfig` is the supported form. The Pulumi-built Omni cluster still uses the legacy fields because the Talos Pulumi provider bundles Talos 1.13.
- **Control-plane-only documents must be on the control-plane machine set.** `KubeProxyConfig` in a cluster-wide patch fails on workers ("only allowed on control plane machines").
- **`$patch: delete` on `KubeFlannelCNIConfig` is how CNI is turned off.** There is no `cni: none` in the new model. Verified: no flannel pods, nodes go Ready once Cilium starts.
- **Taint removal works on a live node** without a reboot (`$patch: delete` on the taint key, as in the Talos docs). `taints: {}` does nothing, and Omni does not remove the taint for a control-plane-only cluster by itself.
- **Config patches can be edited on a running cluster** (Omni updates the machine config in place; no reboot for these documents). Edits made by hand to the `FluxInstance` were not reverted by Talos: inline manifests are applied at config change, not continuously.
- **Size is not a problem.** A 200 KB control-plane patch (Cilium 68 KB, flux-operator with CRDs 121 KB) was accepted. Gateway API CRDs (1.2 MB) would not be; they must come from Flux.
- **The service-account issuer cannot be changed on a live cluster.** Changing `issuerURL` made every existing token invalid (`Unauthorized` from Cilium, Flux, CoreDNS) until pods were restarted. Set it in the template at creation, never edit it. If it ever must change, add the old issuer under `accepted.issuers` first.

### Handing Cilium and flux-operator from Talos to Flux (tested)

helm-controller takes ownership of existing objects, so a `HelmRelease` named `cilium` / `flux-operator` adopts what Talos applied. Two conditions:

1. **Render the bootstrap with `helm template` from the same chart and release name** that the `HelmRelease` uses. The flux-operator `install.yaml` from GitHub does not work: its Deployment selector differs from the chart's, so the upgrade fails with "spec.selector ... field is immutable". With a `helm template` render (plus `--include-crds` and a `Namespace`) the adoption was clean.
2. **Make the bootstrap values differ from the final values only where unavoidable, and set `operator.rollOutPods: true` and `rollOutCiliumPods: true`.** Gateway API CRDs cannot ride in the inline manifest, so the bootstrap Cilium has `gatewayAPI` off. When Flux later enabled it, the Cilium agent waited forever for CRDs the operator had not registered, because the operator Deployment does not restart on a ConfigMap change. With the roll-out flags (config checksum annotations) it converged on its own and the `GatewayClass` became `Accepted`. Without them it needed a manual `rollout restart`.

Also seen: with two control-plane replicas of `cilium-operator` and one node, a rollout deadlocks on anti-affinity. Not a problem with three nodes.

### Flux bootstrap choices

- **flux-operator + `FluxInstance`** is the declarative path (tested). It needs no CLI and no deploy key because the repo is public. `FluxInstance.spec.sync.path` selects the cluster directory. Editing the `FluxInstance` live worked, so it can later be managed from git.
- A private repo would need a `pullSecret`. That secret has the same chicken-and-egg problem as ESO credentials below.
- `fluxcd/flux2` `flux bootstrap` was not tried; it needs a CLI and write access to the repo and offers nothing the operator does not.

## Rendering: where this repo differs from stock Flux

Flux Kustomizations only read plain YAML (or kustomize overlays). The CMP plugin has no equivalent. Tested: a prototype (`tools/experiments/flux-render.ts`) renders each app with the existing `renderApp` and writes the result to a separate branch that `FluxInstance.sync` points at. It works and Flux reconciled new commits within the poll interval (or immediately with a `reconcile.fluxcd.io/requestedAt` annotation).

Layout used, per cluster directory on the rendered branch:

```text
<cluster>/flux/<app>.yaml        Kustomization(s), dependsOn
<cluster>/apps/<app>/...         resources.yaml and/or helm.yaml (HelmRepository|OCIRepository + HelmRelease)
```

Options for delivery:

| Option                                                  | Status   | Notes                                                                                                                                                                |
| ------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rendered branch pushed by CI                            | tested   | Debuggable with `git diff`; needs a bot commit per master push; Flux can lag master.                                                                                 |
| OCI artifact pushed by CI to ghcr.io                    | untested | `FluxInstance.sync.kind: OCIRepository` exists; no bot commits, digest-pinned revisions. The local `gh` token lacks `write:packages`, so only Actions could test it. |
| In-cluster generator (source-watcher ArtifactGenerator) | untested | Composes artifacts but cannot execute Bun; not a replacement.                                                                                                        |

Rendering per cluster works with `ARGOCD_ENV_CLUSTER=<name>` set. With two catalyst clusters present, `bun run render`/`validate` without the variable fail ("Set ARGOCD_ENV_CLUSTER"), as `docs/cluster-selection.md` predicted; with it set they pass. Since CI would set it explicitly for each cluster, the singleton problem does not block a Flux renderer. A cluster directory still needs `apps/` and `cluster.ts` to count as a catalyst cluster.

### Argo to Flux mapping

| Argo behaviour (today)                                                    | Flux equivalent                                                                                                                         | Tested                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `helmReleases` become Helm sources                                        | `HelmRepository`/`OCIRepository` + `HelmRelease`                                                                                        | yes (repo and OCI charts, and chartRef)                                                                                                                                                                                            |
| `parameters` (`--set`)                                                    | nested `values`; needs `--set` type coercion (`"true"` to bool, ints, `null`)                                                           | yes; uncoerced strings failed chart schema validation                                                                                                                                                                              |
| Destination namespace defaults for resources with no `metadata.namespace` | none: Flux requires explicit namespaces                                                                                                 | yes; renderer must inject the app namespace on namespaced kinds. Deployments, Services, HTTPRoutes and ExternalSecrets in 22 to 26 of 41 apps rely on this. A cluster-scoped kind list is needed (about 20 kinds seen in the repo) |
| `CreateNamespace=true`                                                    | emit a `Namespace`; `install.createNamespace` for charts                                                                                | yes                                                                                                                                                                                                                                |
| App with chart + CRs of the chart's CRDs                                  | split into `<app>-chart` and `<app>` Kustomizations with `dependsOn`; one Kustomization fails dry-run because the CRDs do not exist yet | yes (external-secrets)                                                                                                                                                                                                             |
| Argo retry/backoff, ordering by luck                                      | explicit `dependsOn` between Kustomizations (apps using ESO need `external-secrets`, apps with routes need the Gateway API CRDs)        | yes                                                                                                                                                                                                                                |
| `selfHeal: false`                                                         | Flux corrects drift by default for Kustomizations; HelmRelease drift detection is opt-in                                                | partly                                                                                                                                                                                                                             |
| `ignoreDifferences`                                                       | `HelmRelease.spec.driftDetection.ignore`; for Kustomizations, annotations like `kustomize.toolkit.fluxcd.io/ssa: IfNotPresent`          | untested                                                                                                                                                                                                                           |
| `Prune=false,Delete=false` annotations on CRDs/kube-vip                   | `kustomize.toolkit.fluxcd.io/prune: disabled`                                                                                           | untested                                                                                                                                                                                                                           |
| `autoSync: false`                                                         | `spec.suspend: true`                                                                                                                    | untested                                                                                                                                                                                                                           |
| ServerSideApply                                                           | default in Flux                                                                                                                         | yes                                                                                                                                                                                                                                |

Operational difference seen: a Kustomization with `wait: true` that is blocked on an unhealthy `HelmRelease` does not apply the fix until its `timeout` expires (5 min in the test). Use a short `timeout` (2 to 3 min) on chart Kustomizations, and `retryInterval: 1m`.

A typed model package exists: `@kubernetes-models/flux-cd` 4.0.0 (`Kustomization`, `HelmRelease`, `HelmRepository`, `OCIRepository`), so the builders can keep the repo's typed style.

## Secrets: ESO credentials without a stored key

Today `aws-sm-credentials` is a hand-made static IAM key. Tested alternative, end to end on an Omni-managed cluster:

1. Omni template sets the service-account issuer to `https://<host>/<cluster>`.
2. The cluster's JWKS (`kubectl get --raw /openid/v1/jwks`) and discovery document are published at that URL. Any HTTPS static host works; the test used a raw GitHub URL, production would use something under `lab53.net`.
3. AWS: an IAM OIDC provider for that URL and a role trusted for `system:serviceaccount:external-secrets:external-secrets`.
4. ESO: annotate the `external-secrets` ServiceAccount with `eks.amazonaws.com/role-arn`, and use a `ClusterSecretStore` with `auth.jwt.serviceAccountRef` pointing at it.

Result: the store became `Valid` and an `ExternalSecret` synced a value from Secrets Manager with no secret in the cluster. Two traps: the store must not also set `provider.aws.role` (that triggers a second `AssumeRole` on the same role, which AWS denies), and the pod-identity webhook from `irsa.md` is not needed with ESO's `jwt` auth.

The JWKS is stable for the cluster's life, so Pulumi can publish it and create the IAM objects after cluster creation. It changes if the Kubernetes CA/keys are rotated through Omni (untested).

Fallback if IRSA is rejected: a static key written by Pulumi using a short-lived Omni service-account kubeconfig (tested: `omnictl kubeconfig --service-account --ttl 24h` gives a non-interactive kubeconfig that works with `kubectl` through `omni-k8s.int.lab53.net`; not tried with the Pulumi Kubernetes provider).

## Other facts

- `omnictl` works non-interactively with a one-time browser registration. `omnictl kubeconfig --service-account --user <name> --ttl <d>` resolves the item in `clusters/omni/resources/README.md` that said kubectl through the proxy was unchecked: it works.
- Omni-managed clusters need `factory.talos.dev` and the GHCR/Docker Hub registries from their VLAN. Once, a control plane's maintenance-mode install timed out pulling the installer; it recovered on re-sync. The sandbox VLAN has no path to `zot.int.lab53.net`, so renders for new clusters must either set `mirrored: false` or give the mirror a route (the prototype rewrote mirror hosts back to upstream).
- Two clusters can share a machine class and VLAN; they just draw more IPs. Three small control-plane VMs (2 vCPU, 4 GiB) ran Cilium, Flux, ESO and Reloader comfortably.
- Timing: nodes join about 5 to 8 minutes after `sync`; Flux and Cilium converge within four minutes of that.

## Recommendation

1. Use flux-operator with a `FluxInstance` syncing this repo, as tested. Keep Flux bootstrap and Cilium in the Omni template and adopt both with `HelmRelease`s.
2. Generate the three inline manifests and the control-plane patch with a repo script from `versions.ts` (chart versions) and one shared Cilium values file, at `omnictl sync` time, so the bootstrap and the `HelmRelease` can never drift. Do not commit the 200 KB generated patch.
3. Replace `packages/argocd` with a `packages/flux` builder using the mapping above. Split chart and resources Kustomizations, inject namespaces, coerce `parameters`, and derive `dependsOn` from what an app uses (ESO, Gateway API CRDs, Gateway). Render per cluster with `ARGOCD_ENV_CLUSTER` set; give each cluster its own `flux/` and `apps/` directories.
4. Deliver rendered output through a CI-published rendered branch first (tested). Switch to an OCI artifact later by changing `FluxInstance.sync` only, once it has been tried in Actions.
5. Put the issuer URL and the IRSA wiring in the platform cluster template from day one (it cannot be added to a live cluster without breaking tokens). Publish JWKS and create the IAM provider/role from Pulumi.
6. Decide before building: whether the platform cluster pulls through zot (which lives on cluster0 today and must not stay a dependency) or direct from upstream registries.

## Not tested

OCI artifact delivery; Pulumi writing to a cluster through an Omni kubeconfig; `ignoreDifferences` equivalents; `suspend` for `autoSync: false`; Flux notifications to Apprise; Kubernetes CA rotation and its effect on published JWKS; upgrading Talos or Kubernetes on a cluster that carries these patches; a private repository.

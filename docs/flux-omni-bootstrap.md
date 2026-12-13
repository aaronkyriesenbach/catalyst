# Omni-created clusters bootstrapped with Flux: what was tested

Status: research, verified by experiment on Omni v1.13.3 / Talos v1.14.5 / Kubernetes v1.37.3 / Flux v2.10.2 (flux-operator v0.65.0) / Cilium 1.20.4, 2026-12-13. "Tested" means it ran on a real Omni-managed cluster; "untested" means read from docs only.

Reference material lives in `tools/experiments/` (Omni cluster templates, the Cilium bootstrap values and the Gateway test rig). The Flux renderer prototype and the other spike code are only in the tag `archive/flux-exp-code`. Every experiment cluster and the AWS IAM objects used for the IRSA test were deleted; `sandbox` was restored to its template.

## Decision

Omni owns what Flux needs in order to run; Flux owns everything else.

| Owner                                       | Objects                                                                                                        |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Omni (`kubernetes.manifests`, `mode: full`) | Cilium, flux-operator, the `FluxInstance`, and the Gateway API CRDs Cilium's gateway controller reads at start |
| Flux                                        | Everything else, including Cilium's custom resources (IP pools, L2 policies, Gateways)                         |

Reasons:

- A broken Cilium or flux-operator change cannot fix itself through Flux, because Flux needs pod networking. Omni applies through the Kubernetes API, not through pod networking. (Reasoned, not simulated.)
- One owner per object removes the Talos-to-Flux adoption steps found in the first experiments (matching Helm selectors, identical values, Cilium roll-out flags).
- It stays declarative: a template in git, applied with `omnictl cluster template sync`, reconciled by Omni.

Flux is therefore not a `HelmRelease` for Cilium or flux-operator, and the rendered per-cluster output must not contain them.

## The tested design

```text
omnictl cluster template sync            (git: clusters/<name>/omni-cluster.yaml + shared patch + generated manifests)
  -> Omni creates VMs, Talos boots with no Flannel and no kube-proxy
  -> Omni applies kubernetes.manifests once the API is up: cilium, flux-operator, FluxInstance (+ Gateway API CRDs)
  -> FluxInstance sync -> rendered per-cluster artifact -> Kustomizations + HelmReleases for everything else
```

A fresh three-node cluster reached all-Ready about four minutes after the nodes joined and nine minutes after `sync`, with no `kubectl` step.

### Why a patch is still needed

Flannel and kube-proxy come from Talos, not Omni: every generated control-plane config contained `KubeFlannelCNIConfig` and `KubeProxyConfig` documents, and the template schema has no `cni:` field. Cilium is not built in because it needs choices Talos cannot default. A cluster that should start with Cilium therefore opts out of the Talos defaults. That is one small static file shared by every template (`patches: - file:`), not a switch-out: with the document deleted, no Flannel pod ever exists.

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
```

These documents are control-plane only, so the file goes on the `ControlPlane` section. The last document lets the control-plane nodes run workloads (needed for three combined nodes); it was verified on a live node without a reboot. The other, generated part is only the manifest files: Cilium and flux-operator are `helm template` output (68 KB and 121 KB) rendered from the chart versions in `versions.ts` and a Cilium values file.

### Template shape

```yaml
kind: Cluster
name: <cluster>
kubernetes:
  version: v1.37.3
  manifests:
    - name: cilium
      mode: full
      file: cilium.yaml
    - name: flux-operator
      mode: full
      file: flux-operator.yaml
    - name: flux-instance
      mode: full
      file: flux-instance.yaml
talos:
  version: v1.14.5
patches:
  - name: network
    file: network.yaml
---
kind: ControlPlane
machineClass:
  name: <class>
  size: 3
patches:
  - name: cilium-cni
    file: cilium-cni.yaml
```

Examples: `tools/experiments/ownertest/`, `tools/experiments/cnitest/`.

## Omni manifest sync: tested behaviour

| Test                                 | `one-time`                                                                  | `full`                                                                         |
| ------------------------------------ | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Applied on a cluster with no CNI     | yes (waits for the API, not for Ready nodes; node Ready 36 s after)         | yes                                                                            |
| Manifest added to a running cluster  | applied (a `FluxInstance` needing the operator's CRDs worked; Omni retries) | applied                                                                        |
| Content edited later                 | updated in Omni, not applied                                                | applied; in-place Cilium change (Hubble, operator replicas) rolled out cleanly |
| Live field edited by hand            | kept                                                                        | reverted within 2 minutes; fields the manifest does not set are left alone     |
| Live object deleted by hand          | not recreated                                                               | not recreated within 4 minutes; recreated on the next template change          |
| Object removed from manifest         | not tested                                                                  | pruned                                                                         |
| Whole manifest removed from template | not tested                                                                  | everything it applied is deleted (CRDs and ConfigMaps confirmed)               |
| Size                                 | 121 KB accepted                                                             | 1.2 MB (Gateway API CRDs) accepted and applied                                 |

Status per object: `omnictl get clusterkubernetesmanifestsstatuses <cluster>`. Limits from the Omni docs: raw YAML only (no Helm, no Kustomize, no remote URLs).

Hazards of `full`:

- Removing an entry deletes what it applied. Deleting the Cilium entry removes Cilium; deleting a CRD entry removes every resource of that kind (the Gateway API CRDs would take every Gateway and HTTPRoute with them).
- A hand-deleted object stays deleted until the next template change.
- Omni is internal (`omni.int.lab53.net`). GitHub-hosted runners cannot run `omnictl sync`. Applying after a merge needs a self-hosted runner or a tunnel; otherwise a Renovate bump to Cilium reaches clusters only when someone syncs.

## Talos 1.14 facts that shaped the templates

- **Omni emits the new Talos documents** (`KubeNetworkConfig`, `KubeNodeConfig`, `KubeFlannelCNIConfig`, ...). Patches using legacy fields (`cluster.network`, `cluster.proxy`, `cluster.allowSchedulingOnControlPlanes`) are rejected with "already set in the v1alpha1 config". The Pulumi-built Omni cluster still uses the legacy fields because the Talos Pulumi provider bundles Talos 1.13.
- **Control-plane-only documents must be on the control-plane machine set.** `KubeProxyConfig` in a cluster-wide patch fails on workers.
- **CNI off is `$patch: delete` on `KubeFlannelCNIConfig`.** Verified: no flannel pods.
- **Taint removal needs `$patch: delete` on the key.** `taints: {}` does nothing, and Omni does not remove the taint on a control-plane-only cluster.
- **Config patches can be edited on a running cluster** and Omni updates machine config in place.
- **The service-account issuer cannot be changed on a live cluster.** Changing `KubeServiceAccountConfig.issuer.issuerURL` invalidated every token (`Unauthorized` from Cilium, Flux, CoreDNS) until pods restarted. Set it in the template at creation. To change it later, list the old issuer under `accepted.issuers` first.
- **Talos inline manifests (`KubeInlineManifestConfig`)** are applied once, when the name first appears: later content edits, manual edits and deletions are neither reverted nor recreated. They worked (a 200 KB patch was accepted) but give no status and no reconciliation, so Omni `kubernetes.manifests` is preferred.

## Superseded: Flux owning Cilium and flux-operator

The first experiments bootstrapped Cilium and flux-operator with Talos inline manifests and had Flux adopt them as `HelmRelease`s. It worked (all Ready in under four minutes) but only under conditions that disappear when Omni owns them:

- The bootstrap had to be `helm template` output of the same chart and release name. flux-operator's `install.yaml` fails adoption (immutable `spec.selector`).
- Cilium needed `operator.rollOutPods` and `rollOutCiliumPods`, because enabling Gateway API after the CRDs arrived left the agent waiting for CRDs the operator had not registered.
- On one node, two `cilium-operator` replicas deadlock a rollout on anti-affinity.

## Rendering and delivery

Flux Kustomizations read plain YAML; there is no equivalent of the CMP plugin. The renderer runs in CI and Flux reads its output. The renderer is now real (`packages/flux/`, `bun run render-flux <cluster> <outdir>`, described in `docs/flux-delivery.md`); it grew out of the prototype (`tools/experiments/flux-render.ts` in the tag `archive/flux-exp-code`): it renders each app with `renderApp`, writes `flux/<app>.yaml` (Kustomizations) and `apps/<app>/` (resources and Helm objects), and the typed models come from `@kubernetes-models/flux-cd` 4.0.0.

| Delivery                                                                                                        | Result                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rendered branch, `FluxInstance.sync.kind: GitRepository`                                                        | tested; reconciles on new commits                                                                                                                                                                                                                                                                                                                           |
| OCI artifact, `sync.kind: OCIRepository` (pushed with `flux push artifact` to an anonymous `ttl.sh` repository) | tested; synced without credentials, a new push reached the cluster within the 1-minute poll, apps removed from the artifact were pruned. Pushes are not content-deterministic (the digest differs for identical content), so CI must compare a content hash and skip the push when nothing changed. App Kustomizations must reference `kind: OCIRepository` |
| OCI push to ghcr.io from GitHub Actions; cosign `verify`                                                        | untested (local `gh` token lacks `write:packages`)                                                                                                                                                                                                                                                                                                          |

Rendering per cluster works with `ARGOCD_ENV_CLUSTER=<name>`. With two catalyst clusters present, commands without it fail ("Set ARGOCD_ENV_CLUSTER"), as `docs/cluster-selection.md` predicted; with it they pass.

### Argo to Flux mapping

| Argo behaviour (today)                                                    | Flux equivalent                                                                                                             | Tested                                                                                         |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `helmReleases` become Helm sources                                        | `HelmRepository`/`OCIRepository` + `HelmRelease`                                                                            | yes                                                                                            |
| `parameters` (`--set`)                                                    | nested `values` with `--set` type coercion (`"true"`, integers, `null`)                                                     | yes; uncoerced strings failed chart schema validation                                          |
| Destination namespace defaults for resources with no `metadata.namespace` | none: Flux requires explicit namespaces; the renderer injects the app namespace on namespaced kinds                         | yes. Most apps rely on this; a cluster-scoped kind list (about 20 kinds in the repo) is needed |
| `CreateNamespace=true`                                                    | emit a `Namespace`; `install.createNamespace` for charts                                                                    | yes                                                                                            |
| App with a chart plus resources using the chart's CRDs                    | split into `<app>-chart` and `<app>` Kustomizations with `dependsOn`                                                        | yes (external-secrets)                                                                         |
| Argo retry/backoff                                                        | explicit `dependsOn`; `retryInterval: 1m`                                                                                   | yes                                                                                            |
| `selfHeal: false`                                                         | Flux corrects Kustomization drift by default; HelmRelease drift detection is opt-in                                         | partly                                                                                         |
| `ignoreDifferences`                                                       | `HelmRelease.spec.driftDetection.ignore`; Kustomization annotations such as `kustomize.toolkit.fluxcd.io/ssa: IfNotPresent` | untested                                                                                       |
| `Prune=false,Delete=false`                                                | `kustomize.toolkit.fluxcd.io/prune: disabled`                                                                               | untested                                                                                       |
| `autoSync: false`                                                         | `spec.suspend: true`                                                                                                        | untested                                                                                       |
| ServerSideApply                                                           | default                                                                                                                     | yes                                                                                            |

A Kustomization with `wait: true` that is blocked on an unhealthy `HelmRelease` does not apply the fix until its `timeout` expires (5 minutes in the test). Use a 2 to 3 minute timeout on chart Kustomizations.

## Secrets: ESO credentials without a stored key

Tested end to end on an Omni-managed cluster, replacing the static IAM key in `aws-sm-credentials`:

1. The template sets the service-account issuer to `https://<host>/<cluster>` at creation.
2. The cluster's JWKS (`kubectl get --raw /openid/v1/jwks`) and an OIDC discovery document are published at that URL (any HTTPS static host; the test used a raw GitHub URL).
3. AWS: an IAM OIDC provider for that URL and a role trusted for `system:serviceaccount:external-secrets:external-secrets`.
4. ESO: annotate the `external-secrets` ServiceAccount with `eks.amazonaws.com/role-arn` and use a `ClusterSecretStore` with `auth.jwt.serviceAccountRef`.

Result: the store became `Valid` and an `ExternalSecret` synced from Secrets Manager with no secret in the cluster. The store must not also set `provider.aws.role` (it triggers a second `AssumeRole` that AWS denies); the pod-identity webhook from `irsa.md` is not needed with ESO's `jwt` auth. Fallback: a static key written by Pulumi using `omnictl kubeconfig --service-account --ttl 24h` (the non-interactive kubeconfig works with `kubectl` through `omni-k8s.int.lab53.net`; not tried with the Pulumi Kubernetes provider).

## Image sources

Everything upstream of and including the platform cluster (omni and platform) pulls directly from upstream registries. Everything downstream uses zot, which will live on the platform cluster.

- `mirrored` in `versions.ts` is global today; it must become a per-cluster setting in `cluster.ts`, resolved by `image()` and `mirrorRepository()`.
- `gitops.unmirroredChartImages` mostly disappears: what zot needs is upstream by definition.
- The bootstrap generator must apply the same rule to the Cilium and flux-operator manifests and to `FluxInstance.spec.distribution.registry`.
- Downstream VLANs need a firewall policy to the platform zot. Verified: the sandbox VLAN resolves `zot.int.lab53.net` (to the cluster0 gateway VIP) but the connection times out.
- Talos's own images (kubelet, etcd) need a registry mirror setting on downstream clusters; untested.
- Rendered artifacts belong on ghcr.io, not zot, so the platform cluster never pulls its own configuration from itself.

## Other facts

- `omnictl` works non-interactively after a one-time browser registration; keys expire and re-register through the browser. `omnictl kubeconfig --service-account --user <name> --ttl <d>` gives a non-interactive kubeconfig; `kubectl` through the Omni proxy works, which closes the "not yet checked" item in `clusters/omni/resources/README.md`.
- Two clusters can share a machine class and VLAN. Three small control-plane VMs (2 vCPU, 4 GiB) ran Cilium, Flux, ESO and Reloader comfortably.
- Once, a control plane's maintenance-mode install timed out pulling the installer from `factory.talos.dev`; it recovered on re-sync.

## Open design questions (rendering and shared apps)

Settled: delivery is an OCI artifact per cluster (branch is the tested fallback); Omni owns Cilium, flux-operator, the `FluxInstance` and the Gateway API CRDs. Still open:

1. **Shared apps.** Placement is the directory today, so an app lives in one cluster. Besides Cilium, cert-manager, ESO, reloader and the CSI will exist on several clusters.
2. **Per-cluster resolution.** The `cluster` singleton is read at import time in `packages/k8s/secrets.ts` (the AWS key prefix) and `packages/platform/waf.ts` (trusted CIDRs), plus a handful of apps; image source, gateway reference and hostnames are not yet per cluster.
3. **Cross-cluster derivation.** `authentik` already derives from `catalog.entries` across all clusters; `gatus` and `limit-ranges` read one cluster. What aggregates across clusters and what does not.
4. **Hostname and DNS ownership** across clusters, and a cross-cluster uniqueness check (`validate` checks one cluster).
5. **Dependencies** between Kustomizations: declared (`BaseApp.dependsOn`, validated for existence and cycles by the renderer).
6. **Publishing:** done in `.github/workflows/publish.yml` and `tools/publish-flux.ts` (see `docs/flux-delivery.md`; the ghcr.io push is untested until the workflow first runs). Promotion channels and signing remain open, and so does what applies the Omni templates given that Omni is not reachable from GitHub-hosted runners.
7. **Verification:** `render-all`, `render-charts` and `validate` iterate every cluster and `verify.yml` runs the Flux checks. A render check for the Omni manifests is still open.

## Not tested

OCI push from GitHub Actions and cosign verification; Pulumi writing to a cluster through an Omni kubeconfig; `ignoreDifferences`, `Prune=false` and `suspend` equivalents; Flux notifications to Apprise; Kubernetes CA rotation and its effect on published JWKS; upgrading Talos or Kubernetes on a cluster carrying these patches; a replacement control-plane node; a deliberately broken Cilium upgrade recovered through Omni; a private repository; Talos registry mirrors.

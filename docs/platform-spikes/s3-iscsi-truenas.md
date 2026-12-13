# S3: iSCSI and TrueNAS CSI prerequisites on Omni-managed Talos 1.14

Date 2026-12-13. Omni v1.13.3, Talos 1.14.5, Kubernetes 1.37.4, `truenasCsi` chart 1.4.0 (driver v1.4.0), `iscsi-tools` extension from the Image Factory, snapshot CRDs v8.6.0.

## Question

What does an Omni template need for the TrueNAS CSI driver (iSCSI) to run on an Omni-managed cluster?

## Setup

Cluster `spike-s3` (one combined control-plane node, `sandbox-small`, VLAN 30) from `spike-s3.yaml`: the shared Cilium bootstrap, the CNI patch from the experiment rigs and `systemExtensions: [siderolabs/iscsi-tools]` on the machine set. The chart was installed with `truenas-values.yaml` (URL, portal and class copied from `clusters/omni/infra/platform/truenas-csi.ts`). The three snapshot CRDs were applied first.

The NAS test needed two UniFi policies (`sandbox` zone to the NAS on 443 and 3260). The user approved UniFi changes in this run; the policies were applied through the `lab-unifi` stack, the test ran for about three minutes, and both were removed again (`pulumi preview` on `prod` reports 27 unchanged resources afterwards). The test used the `omni` TrueNAS API key from the `lab-truenas` stack (read with `pulumi stack output`, never printed), which carries the admin user's privileges; the Secret and the cluster were deleted afterwards.

## Results

| Claim                                                                                       | Status    | Evidence                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `iscsi-tools` through the template's `systemExtensions`                                     | TESTED    | Omni created a schematic for the machine set; the node booted with the extension                                                                                                                                                                                                                                                                                     |
| `iscsiadm` on the host                                                                      | TESTED    | `nsenter --mount=/proc/1/ns/mnt -- /usr/local/sbin/iscsiadm --version` returns `2.1.13`; `/usr/sbin/iscsiadm` does not exist; the host has no `sh` or `ls`. A hostPID pod can reach the host's mount namespace this way, as `clusters/omni/AGENTS.md` says                                                                                                           |
| Without a bind mount the kubelet cannot see `/etc/iscsi`                                    | TESTED    | a pod with a `hostPath` of type `Directory` on `/etc/iscsi` stays `ContainerCreating`: `hostPath type check failed, /etc/iscsi is not a directory ... path "/etc/iscsi" does not exist`. The chart's node DaemonSet has exactly this volume (`iscsi-dir`, type `Directory`) and sat in `ContainerCreating` the same way                                              |
| Legacy `machine.kubelet.extraMounts` (the Pulumi cluster's patch) under Omni and Talos 1.14 | TESTED    | `omnictl cluster template validate` passes and the sync is accepted, but the machine config is **not applied**: `ClusterMachineConfigStatus.lastconfigerror` is `kubelet config is already set in v1alpha1 config (.machine.kubelet)` (Omni emits a `KubeletConfig` document, and the two sources are mutually exclusive). The node keeps its previous configuration |
| A new document that bind-mounts a host path into the kubelet                                | DOCS-ONLY | Talos 1.14's `KubeletConfig` has only `image`, `config`, `extraArgs`, `clusterDNS` and `defaultRuntimeSeccompProfileEnabled`; the document map shows no extra-mounts replacement. `.machine.kubelet` is deprecated in favour of it                                                                                                                                   |
| `EtcFileConfig` to create something under `/etc/iscsi`                                      | TESTED    | rejected: `EtcFileConfig/iscsi/spike.conf: user etc file "iscsi/spike.conf" is managed by Talos`                                                                                                                                                                                                                                                                     |
| Workaround: change the node DaemonSet's `iscsi-dir` volume to `DirectoryOrCreate`           | TESTED    | `kubectl patch` of the volume type: `truenas-csi-node` ran 3/3. The directory is created in the kubelet's view and persists; flipping the type back to `Directory` afterwards still worked. Inside the pod `iscsiadm --version` returns `2.1.13` through the chart's `nsenter` wrapper, so no host `/etc/iscsi` mount was needed for the data path                   |
| The chart without NAS reachability                                                          | TESTED    | the controller connects to `wss://<NAS>/api/current`, times out on `/api/versions` after 30 s, and exits with `failed to connect to TrueNAS`; `CrashLoopBackOff`. The node plugin also restarts until the controller side works. With the UniFi policy but a dummy key: `WebSocket connected, authenticating`, then `TrueNAS authentication rejected`                |
| End to end with a throwaway PVC                                                             | TESTED    | `spike-truenas-iscsi` class (`reclaimPolicy: Delete`), a 1 Gi PVC: `Bound`, attached, mounted as `/dev/sdb` ext4, the pod wrote and read a file. Deleting the pod and PVC removed the zvol (`DeleteVolume ... tank/pvc-...`, 6.4 s) and the PV                                                                                                                       |

## Network flows needed

| From                           | To                   | Port             | Purpose                                                     |
| ------------------------------ | -------------------- | ---------------- | ----------------------------------------------------------- |
| cluster VLAN (controller pods) | NAS `192.168.53.120` | 443/TCP (wss)    | TrueNAS API: provision, snapshot, delete                    |
| cluster VLAN (every node)      | NAS                  | 3260/TCP         | iSCSI sessions                                              |
| cluster VLAN                   | NAS                  | 2049, 111 (opt.) | only if NFS volumes are used, as `omni-to-nas` allows today |

The UniFi change used was `tcpPorts([443, 3260], { from: "sandbox", to: "internal", toIps: [site.nas.ip] }, "spike-sandbox-to-nas")`, the same shape as `omni-to-nas`.

## Gotchas

- `omnictl cluster template validate` does not check the machine config against the generated documents; always read `ClusterMachineConfigStatus` (`lastconfigerror`) after a patch.
- The in-tree iSCSI volume plugin is deprecated and breaks with Talos 1.14's workload isolation; a CSI driver (as here) is the supported way.
- The chart renders the `Directory` type; under Flux use a `HelmRelease` `postRenderers` kustomize patch (DOCS-ONLY here) or an upstream chart option.
- Retain-class volumes leave the zvol and target on the NAS after deleting the PVC; this spike used a `Delete` class so nothing was left behind.
- The Talos nodes' first iSCSI login happens from the node's IP, not the pod's, so the NAS policy is per node VLAN.
- The API key in use belongs to the admin user, which means a compromised spike cluster would have NAS admin rights; the platform should hold a narrower key.

## Recommendation

Add `siderolabs/iscsi-tools` through the template, install the chart with the node DaemonSet's `iscsi-dir` volume changed to `DirectoryOrCreate`, and allow 443 and 3260 from every cluster VLAN that uses the driver. Do not use the legacy kubelet `extraMounts` patch on Omni-managed Talos 1.14 clusters. Keep the `Retain` class for production data and a separate `Delete` class for tests.

## Upstream status and latest versions (checked 2026-12-13)

The `postRenderers` route was approved on the condition that the latest versions still lack a direct fix.

| Component                     | Pinned here           | Latest                                                                          | Result                                                                                                                                                                                                                                                                                                |
| ----------------------------- | --------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `truenasCsi` chart and driver | 1.4.0                 | 1.4.0 (released 2026-10-05; `master` at 2026-11-03 still has `type: Directory`) | no value or default change; the chart exposes no volume override at all (`values.yaml` has only `nodeSelector`, tolerations and `extraObjects`)                                                                                                                                                       |
| Upstream tracking             |                       |                                                                                 | issue #80 (Incompatible with Talos Linux, open since 2026-10-15), #84 (node DaemonSet requires `/etc/iscsi` even for NVMe-oF only, open), PR #93 (changes `iscsi-dir` to `DirectoryOrCreate`; open since 2026-12-03, mergeable, no review). A commenter on #80 works around it with a kustomize patch |
| Talos                         | 1.14.5                | 1.14.8 (stable; 1.15 is rc)                                                     | re-tested on a fresh Omni cluster with `iscsi-tools` on Talos 1.14.8: the `hostPath` probe on `/etc/iscsi` still fails (`path "/etc/iscsi" does not exist`). The Talos 1.15 `KubeletConfig` reference lists the same fields as 1.14 (no mounts)                                                       |
| Omni                          | 1.13.3 (the instance) | 1.14.2                                                                          | not re-tested: the instance was not upgraded. The legacy-patch rejection comes from Talos's own validation (`.machine.kubelet` against the `KubeletConfig` document), but this is unconfirmed on Omni 1.14                                                                                            |
| Kubernetes                    | 1.37.3 / 1.37.4       | 1.37.4                                                                          | current                                                                                                                                                                                                                                                                                               |

So no released or merged version fixes it, and PR #93 is the exact change tested here. Related open issue #97 (controller and node plugin cannot start while TrueNAS is unreachable) matches the crash loop seen without NAS reachability.

## Open decisions

1. **How to deliver the `DirectoryOrCreate` change:** decided: `postRenderers` in the Flux `HelmRelease` (the condition above holds), plus a comment on PR #93 and a note to drop the patch when a release includes it. Add a render-time check that the rendered DaemonSet carries the expected volume so a renamed volume fails CI instead of silently dropping the patch.
2. **API key scope** for platform clusters (narrower than the admin-owned `omni` key).
3. **Which cluster VLANs get NAS access** (every cluster that mounts iSCSI volumes needs 3260 from its nodes).

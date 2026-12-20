# Omni cluster template generator

`bun run omni-template <cluster> <outdir>` writes everything `omnictl cluster template sync` needs for a catalyst cluster that Omni creates and Flux reconciles. Design and evidence: `docs/flux-omni-bootstrap.md` and `docs/platform-spikes/`. Nothing it writes is committed: the output holds 1.4 MB of Gateway API CRDs and Helm output, so `<outdir>` is normally under `/tmp`.

## Inputs

| Input                                   | Where                       | What it carries                                                                                                           |
| --------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `clusters/<name>/omni.ts`               | per cluster, default export | `OmniCluster` (`packages/omni/types.ts`): machine class, control-plane size, system extensions, VIP link, issuer, backups |
| `clusters/<name>/cluster.ts`            | per cluster                 | pod and service CIDRs, API VIP, `delivery.artifactRepository`, `imageSource`                                              |
| `packages/versions/versions.ts`         | shared                      | Talos, Kubernetes, Gateway API CRD pins (`infraVersions`), Cilium and flux-operator chart versions (`helmCharts`)         |
| `packages/omni/cilium-values.yaml`      | shared                      | Cilium Helm values (kube-proxy replacement, KubePrism, WireGuard, L2 announcements, Gateway API)                          |
| `packages/omni/patches/cilium-cni.yaml` | shared                      | Control-plane Talos patch: kube-proxy off, Flannel deleted, control-plane taint removed                                   |
| `packages/omni/internal-root-ca.pem`    | shared                      | Public lab53 root CA, used by the registry mirror patch                                                                   |

`serviceAccountIssuer("<cluster>")` (`packages/omni/issuer.ts`) builds the issuer URL `https://lab53-oidc.s3.us-east-1.amazonaws.com/<cluster>` and its `keys.json` JWKS URI from the bucket facts of spike S1. It is a stand-in for `site.irsa` from the `infra/aws` branch: replace its body with that helper once merged and nothing else changes.

## Output

| File                                                 | What it is                                                                                                                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `omni-cluster.yaml`                                  | The cluster template: versions, `features.backupConfiguration`, four `full` manifests in the order Gateway API CRDs, Cilium, flux-operator, `FluxInstance`; the machine set and its patches |
| `machine-class.yaml`                                 | The `MachineClass` for the Proxmox provider (`omnictl apply`)                                                                                                                               |
| `gateway-api-crds.yaml`                              | The experimental bundle at the `gatewayApiCrds` pin, fetched from the GitHub release; the generator fails if any CRD reports another bundle version or channel                              |
| `cilium.yaml`                                        | `helm template cilium` from `cilium-values.yaml` with `--api-versions gateway.networking.k8s.io/v1/GatewayClass`                                                                            |
| `flux-operator.yaml`                                 | `helm template --include-crds --set web.configSecretName=...` plus the `flux-system` Namespace                                                                                              |
| `flux-instance.yaml`                                 | `FluxInstance` syncing `oci://<delivery.artifactRepository>`, `ref: latest` (or `fluxArtifactRef`), `path: flux`, interval 1m                                                               |
| `cilium-cni.yaml`, `network.yaml`, `api-server.yaml` | Talos patches (below)                                                                                                                                                                       |
| `registry-mirror.yaml`                               | Only when `cluster.imageSource` is `mirror`                                                                                                                                                 |

Helm must be on `PATH`. The output is deterministic (two runs are byte-identical): Hubble TLS is off in the Cilium values, because the chart's default would write freshly generated private keys into the manifest, which would rotate the Cilium CA and roll every agent on every `sync`. A check fails the generator if a Secret with `tls.key` or `ca.key` appears.

### Talos patches

- Cluster-wide `network.yaml`: `KubeNetworkConfig` with the pod and service CIDRs from `cluster.ts`. Cilium runs in `ipam.mode: kubernetes`, so it follows the node pod CIDRs Talos allocates and takes no CIDR of its own.
- `ControlPlane` `cilium-cni.yaml`: the research patch (`KubeProxyConfig` disabled, `KubeFlannelCNIConfig` `$patch: delete`, `KubeNodeConfig` taint and label removal). These documents are control-plane only.
- `ControlPlane` `api-server.yaml`: `Layer2VIPConfig` for `cluster.network.vips.api` on `apiVipLink`, `KubeServiceAccountConfig` with the issuer, and `KubeAPIServerConfig` with `service-account-jwks-uri` and the VIP in `certExtraSANs`. The issuer sits on the control plane (as in the S1 test) because the API server documents exist only there. Nodes use DHCP: the VIP document does not stop Talos's default DHCP on the link (checked in `operator_config.go` of v1.14.8).
- Trusted issuers: a cluster whose `omni.ts` sets `trustedIssuers` also gets a `KubeAuthenticationConfig` in `api-server.yaml`. It keeps Talos's default anonymous rule (`/livez`, `/readyz`, `/healthz` only, because `configuration` replaces the default) and adds one `jwt` authenticator per issuer: the issuer URL, one audience, `sub` as the username with a prefix, and a claim rule that accepts only the one expected `sub`. Today this is the platform's service-account issuer on the clusters that receive pushed OIDC secrets (`pushIdentity` in `packages/core/federation.ts`, `trustedPushIssuer` in `packages/omni/issuer.ts`); the platform's refresher mints the tokens (`clusters/platform/AGENTS.md`). Talos 1.14 sets `--authentication-config` itself and rejects `--oidc-*` in `extraArgs`, so `KubeAuthenticationConfig` is the only way. The API server fetches `<issuer>/.well-known/openid-configuration` and `keys.json` from S3 on demand and retries, so an unreachable bucket does not stop it from starting; the downstream VLAN needs TCP 443 to the internet (`infra/unifi`). Check after a sync: `kubectl get --raw /livez` still answers, the `kube-apiserver` static pod restarted on every control plane node, and `omnictl get clustermachineconfigstatuses -o yaml | rg lastconfigerror` is empty.
- The VIP link is `eth0`: the S4 failover test isolated nodes by dropping packets on `eth0` of Omni-provisioned Proxmox VMs and the lease moved. The provider creates one virtio NIC (`provision.go` v0.3.0). Verify with `talosctl get links` after the first boot. If the name were wrong the VIP would simply not come up; Omni reaches the cluster over SideroLink and does not use the VIP.
- `iscsi-tools` comes from `systemExtensions`. Never use `machine.kubelet.extraMounts` (S3): Omni and Talos 1.14 reject the legacy field and the machine config is not applied.

### Manifest checks

`assertManifestGroup` (`manifest-check.ts`) runs inside the generator and fails with a list of problems:

- Every namespaced object's namespace is defined by a `Namespace` in the same group, or is `default`, `kube-system`, `kube-public` or `kube-node-lease`. A missing one blocks every manifest of the cluster with only `ClusterKubernetesManifestsStatus.lasterror` as a symptom (S7). The generator adds the missing `Namespace` once, to the first file that uses it (`flux-system` goes into `flux-operator.yaml`). Defining a namespace in two `full` manifests would give two owners and let one removal delete it; `kube-system` is never defined because removing its manifest would delete it.
- A namespaced object without `metadata.namespace` is rejected.
- Every custom resource has its CRD in the group (the `FluxInstance` needs flux-operator's), except `cilium.io` kinds, which the Cilium operator registers itself.
- Every custom resource sets only fields its CRD defines (this checks the `FluxInstance` against the real CRD).

`bun run test-omni` runs the unit tests (`packages/omni/*.test.ts`), including: the service-account issuer and JWKS URI are always emitted on the control plane and the generator refuses to finish without them; the registry mirror patch; the machine class; the namespace and CRD checks.

## Workflow

```sh
export OMNICONFIG=/tmp/omni/omniconfig SIDEROV1_KEYS_DIR=/tmp/omni/keys   # see clusters/omni/resources/README.md
bun run omni-template platform /tmp/platform-omni
omnictl apply -f /tmp/platform-omni/machine-class.yaml
omnictl cluster template validate -f /tmp/platform-omni/omni-cluster.yaml
omnictl cluster template diff -f /tmp/platform-omni/omni-cluster.yaml
omnictl cluster template sync -f /tmp/platform-omni/omni-cluster.yaml
omnictl get clusterkubernetesmanifestsstatuses platform
omnictl get clustermachineconfigstatuses -o yaml | rg lastconfigerror
```

`validate` checks the template only. It does not check the machine config Omni generates from the patches, so after every patch change read `ClusterMachineConfigStatus.lastconfigerror` (S3: a rejected legacy patch validated fine and was never applied). `sync` is run by a person with access to Omni; GitHub-hosted runners cannot reach it (`docs/flux-omni-bootstrap.md`). Regenerate before every `diff` and `sync` so `versions.ts` and `cluster.ts` changes reach the cluster.

### Pin and roll back Flux

`fluxArtifactRef` in `clusters/<name>/omni.ts` becomes `FluxInstance.spec.sync.ref`. The default is `latest`, which follows every published artifact. To pin or roll back, set it to a tag or digest of the artifact (for example `sha-0123abc`), regenerate and `sync`. Omni re-applies the `FluxInstance` in place and Flux pulls that artifact within a minute. Remove the field to follow `latest` again.

### Resize machines

A machine request copies the class's `providerdata` when the machine is created, so editing a class does not resize running machines, but every machine created afterwards uses the edited values (TESTED on the external cluster, 4 to 6 GiB). Edit `memoryMb` in `omni.ts` (keep the class `name`), regenerate and `omnictl apply -f machine-class.yaml`; the `MachineRequestSet` then carries the new value and the existing `MachineRequest`s keep the old one. To replace the machines, one at a time, with `omnictl` from a matching version (`omnictl version` must equal the backend):

1. In the generated `omni-cluster.yaml` (never committed) set the control plane `size` to 4 and `sync`. A fourth machine with the new size joins; wait for the cluster to be `HEALTHY` and every workload available.
2. Drain an old node (`kubectl drain <node> --ignore-daemonsets --delete-emptydir-data`) so its pods and volumes move first, then delete its request: `omnictl delete machinerequest <request-id> -n infra-provider` (the request id is the VM name suffix). Omni recreates the machine from the edited class. Deleting only the `MachineSetNode` does nothing useful: Omni wipes the machine and allocates the same VM again.
3. Repeat for each old node, then set `size` back to 3 and `sync`: Omni removes a drained or old node, not a new one (it did both times), and destroys its VM. Check with `omnictl get machinesetnodes`.
4. A VM that was migrated between Proxmox nodes by hand (`docs/external-cluster-runbook.md`, Rebalancing) is recorded by the provider on its original node, so when its machine request is deleted the provider logs `VM or its node no longer exists, treating as already deprovisioned` and leaves the VM running. Stop and `qm destroy <id> --purge` it by hand and remove its `user-data-<id>.iso`.

The provider's `round-robin` places each new VM on the host with the fewest VMs of that request set (ties by host name), and the three replacements here all landed on andromeda, so check `pvesh get /cluster/resources --type vm` after every step and move VMs by hand when a host is short of memory. A host that runs out of RAM starts swapping guests, and the NAS VM on sirius is the most exposed.

### Restore etcd (S7)

Restore works only while the `Cluster` resource exists; deleting the cluster loses its backups. Delete the control-plane machine set (`omnictl delete machineset platform-control-planes`), then sync a copy of the generated `omni-cluster.yaml` whose `ControlPlane` has `bootstrapSpec: { clusterUUID: <omnictl get clusteruuid>, snapshot: <name from omnictl get etcdbackup -l omni.sidero.dev/cluster=platform> }`. Do not commit that copy. TESTED on a one-node cluster in about six minutes; the three-node case is untested. Omni's backups live on Omni's own `local` volume, so they are lost with it. Restart kubelets on workers afterwards (the platform has none).

### Gotchas

- After any Kubernetes CA rotation (`omnictl cluster secret rotate kubernetes-ca`) restart the Cilium operator (`kubectl -n kube-system rollout restart deploy/cilium-operator`); it otherwise runs without the Gateway controller (S1/S2).
- Omni cannot change the Talos and Kubernetes versions in the same sync. Bump one in `versions.ts`, sync, wait for the cluster to be healthy, then bump the other. Bumping both in one regeneration leaves the second change unapplied or rejected.
- The service-account issuer cannot change on a live cluster: it invalidates every token until pods restart. To move it, list the old URL under `KubeServiceAccountConfig.accepted.issuers` first. The IAM OIDC provider in AWS names the same URL.
- Removing a `full` manifest from the template deletes what it applied. Removing the Gateway API CRD entry deletes every Gateway and HTTPRoute; removing Cilium removes the CNI.
- A hand-deleted object from a `full` manifest is recreated only on the next template change.
- A machine class edit never resizes running machines, but later machines use the edited values; see Resize machines.
- Cilium policy audit mode is not used. It is an agent setting in the Cilium manifest this template generates, so enabling and later disabling it would each need a template sync, and it applies to the whole cluster. The platform's network policies are owned by Flux and were enforced namespace by namespace through Flux instead (`docs/network.md`). zot is anonymous and read-only for downstream clusters, so no policy has to guard against pushes.

## Registry mirror for downstream clusters

`registryMirrorPatch(caPem)` (`packages/omni/registry-mirror.ts`) returns the shared Talos patch for clusters that pull through zot: one `RegistryMirrorConfig` per registry in `site.mirror.prefixes` with endpoint `https://zot.int.lab53.net/v2/<prefix>` and `overridePath: true`, and one `RegistryTLSConfig` for the mirror host carrying the CA. It never sets `skipFallback`, so a cluster can still start while zot is down (an uncached pull then costs about 30 s, S5). The mirror applies to every image containerd or Talos pulls, including Cilium, flux-operator and Talos's kubelet, so the Omni manifests keep upstream image names.

The generator calls it for any cluster whose `cluster.ts` sets `imageSource: "mirror"`, with `packages/omni/internal-root-ca.pem` as the CA, and attaches it as a cluster-wide patch. `clusters/platform` is `upstream` and does not use it. The CA is the lab53 root, a public certificate copied from the cluster0 `internal-root-ca-bundle` trust-manager Bundle (`kubectl -n stalwart get cm internal-root-ca-bundle`); it is also the `rootCertPem` output of `infra/pki`. It lives in the Talos config rather than being distributed by trust-manager because Talos reads it before Kubernetes exists. If the root CA is ever replaced, replace the PEM file and sync every downstream cluster.

Requirements outside this package: `zot.int.lab53.net` must resolve in real DNS before any downstream node boots (`StaticHostConfig` is applied too late for the first pull), and each downstream VLAN needs a UniFi policy to the platform zot on 443 (S5).

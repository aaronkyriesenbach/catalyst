# Omni cluster infrastructure

Pulumi (TypeScript on Bun) builds a Talos cluster on Proxmox that runs Omni, then Omni manages every other cluster. The cluster is deliberately independent of cluster0: nothing here pulls through the zot mirror or depends on its Traefik.

Addresses, VLANs and hostnames all come from `site.ts` (`site.network`, `site.omni`, `site.proxmox`); `packages/core/network.ts` makes a wrong plan fail `bun run typecheck`.

## Projects

| Order | Project (stack `prod`) | Path                           | What it owns                                           |
| ----- | ---------------------- | ------------------------------ | ------------------------------------------------------ |
| 1     | `lab-unifi`            | `infra/unifi`                  | Lab VLANs, firewall zones and the inter-zone policies. |
| 2     | `lab-proxmox`          | `infra/proxmox`                | PVE datacenter config, apt, storage, SDN, users.       |
| -     | `lab-truenas`          | `infra/truenas`                | TrueNAS host: datasets, shares, services, API keys.    |
| -     | `lab-cloudflare`       | `infra/cloudflare`             | Cloudflare tunnel and the per-cluster DNS tokens.      |
| -     | `lab-aws-foundation`   | `infra/aws/foundation`         | KMS key, Omni backup bucket, SES identity, IAM users.  |
| 3     | `omni-cluster`         | `clusters/omni/infra/cluster`  | Talos VMs, Talos config, Cilium, Gateway API CRDs.     |
| 4     | `omni-platform`        | `clusters/omni/infra/platform` | LB pool, cert-manager, Gateway, DNS, Dex, CSI, Omni.   |
| 5     | `omni-config`          | `clusters/omni/infra/config`   | Omni service accounts and the Proxmox infra provider.  |

Run Pulumi with the host `pulumi` CLI: `pulumi up`.

## One-time setup

```sh
bun install
pulumi login          # Pulumi Cloud, free plan
```

Do `infra/proxmox/bootstrap/README.md` first. Then per project, `pulumi stack init prod` and set the secrets:

| Project              | Secret config                                        |
| -------------------- | ---------------------------------------------------- |
| `lab-unifi`          | `unifi:apiKey` (a new UniFi API key)                 |
| `lab-aws-foundation` | none (AWS credentials only)                          |
| `lab-proxmox`        | `apiToken` (`pulumi@pve!automation=...`)             |
| `omni-cluster`       | `apiToken` (same token), `unifi:apiKey`              |
| `omni-platform`      | `etcdEncryptionKey`, `unifi:apiKey`, AWS credentials |
| `omni-config`        | none                                                 |

Replace the `PLACEHOLDER` values in each `Pulumi.prod.yaml` (`aws:profile`, and `<org>` in the `clusterStack`, `foundationStack`, `cloudflareStack`, `truenasStack` and `proxmoxStack` references).

```sh
sh clusters/omni/infra/platform/generate-etcd-key.sh |
  pulumi config set --secret etcdEncryptionKey
```

The key also lands in AWS Secrets Manager (`lab53/omni/omni/etcd-encryption-key`). Losing it loses Omni's data, so keep that copy.

`omni-platform` needs no hand-made API tokens. It reads the cert-manager DNS token (`omniCertManagerApiToken`, scoped to DNS Write and Zone Read on `lab53.net`) from `lab-cloudflare` and the CSI driver's API key (`omniApiKeyValue`) from `lab-truenas`, through `cloudflareStack` and `truenasStack`. Both are dedicated to Omni, so either can be rotated or revoked without touching cluster0. Apply those two stacks first; the AWS KMS secrets provider on `lab-cloudflare` needs a live AWS session.

## Bring-up

1. `lab-unifi`, then `lab-proxmox`, then `lab-aws-foundation` (it needs only AWS credentials, and `omni-platform` reads the backup bucket and key from it). Also `lab-cloudflare` and `lab-truenas`, which hold the Omni DNS token and the CSI API key that `omni-platform` reads.
2. `omni-cluster`. Talos boots from the factory image, gets its reserved address, and Pulumi applies the config, bootstraps and installs Cilium. Nodes are `NotReady` until Cilium runs.
3. `omni-platform` with `omniEnabled: "false"`. This brings up the LB pool, cert-manager, the Gateway, DNS, Dex and the TrueNAS CSI driver with its `truenas-iscsi` StorageClass.
4. Check the driver, then set `omniEnabled: "true"` and run `omni-platform` again: the `truenas-csi` pods are Ready on every node and `kubectl get csidrivers csi.truenas.io` exists. Omni's PVC binds to a new zvol on the NAS. Once the volume works, step 3 and this one could be a single run; they are two so the first-run checks below fail before Omni is waiting on them.
5. `omni-config`. It reads the initial service-account key out of the Omni pod, creates the Proxmox infrastructure provider and runs it in `omni-infra-provider`. It needs `kubectl` on the workstation.

Log in at `https://omni.int.lab53.net` as `aaron@lab53.net` through Dex. The password is a Pulumi output: `pulumi stack output --show-secrets dexAdminPasswordOutput` in `omni-platform`.

## Verify on first run

- **Talos ingress firewall.** Apply with `--mode=try` if you change it by hand. The rules assume pods reach the API server on the node address (hence the pod and service subnets on `6443`). The Gateway reaches the nodes through its VIPs, so `443/tcp` and the SideroLink WireGuard port need rules too (verified: without them the VIP times out).
- **Talos provider limits.** The Talos Pulumi provider bundles Talos 1.13 machinery, so it rejects newer-style documents such as `KubeProxyConfig` and `KubeFlannelCNIConfig`. `disableDefaultNetworking()` uses the long-standing `cluster.network.cni` and `cluster.proxy` fields instead. Talos already exempts `kube-system` in PodSecurity, so the patch must not list it again, or kube-apiserver refuses to start.
- **Cilium Gateway on Talos.** Verified: it works without `bpf.tproxy`. A pod that calls a Gateway hostname (Omni to Dex, the infra provider to Omni) has its egress checked against the real backend pods at the proxy, so its `CiliumNetworkPolicy` must allow those pods and port (the symptom is `403 Access denied`). `ingress` and `world` alone are not enough.
- **Gateway address.** `spec.addresses` and the `lbipam.cilium.io/ips` annotation must match the Cilium 1.20 documentation; the pool and L2 policy are in `platform/load-balancer.ts`.
- **Omni etcd listener.** Verified: Omni binds `https://0.0.0.0:2379` and the backup job reaches `omni-etcd:2379` over mTLS and uploads a snapshot to the bucket.
- **Omni initial service account.** `auth.initialServiceAccount.enabled` must be `true`, or Omni never writes `/initial-key/key` and `omni-config` waits for it.
- **kubelet-serving-cert-approver** runs in its own namespace under the cluster-wide `restricted` Pod Security default; label that namespace if the pod is rejected.
- **iSCSI on Talos.** The kubelet runs in its own container and does not see the host's `/etc/iscsi`, which the `iscsi-tools` extension creates. `machine.kubelet.extraMounts` in `nodePatch` bind-mounts it, or the `truenas-csi-node` pods stay in `ContainerCreating`. If a volume attaches but never mounts, check `iscsiadm` resolves on the host (`/usr/local/sbin`) and that the nodes reach the NAS on 3260. The TrueNAS API must also answer on 443 from the `omni` zone. Verified with a throwaway PVC and pod. The `Retain` class leaves the zvol and its iSCSI target on the NAS to delete by hand.
- **Generated SDK.** `omni-config/sdks/omni` comes from `pulumi package add terraform-provider registry.terraform.io/siderolabs/omni 0.1.0-beta.0`. After regenerating it, change the type-only re-exports in its `index.ts` to `export type` (see `tsconfig.json` and `isolatedModules`).

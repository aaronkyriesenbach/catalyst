# Omni cluster infrastructure

Pulumi (TypeScript on Bun) builds a Talos cluster on Proxmox that runs Omni, then Omni manages every other cluster. The cluster is deliberately independent of the other clusters: nothing here pulls through the zot mirror.

Addresses, VLANs and hostnames all come from `site.ts` (`site.network`, `site.omni`, `site.proxmox`); `packages/core/network.ts` makes a wrong plan fail `bun run typecheck`.

## Projects

| Order | Project (stack `prod`) | Path                           | What it owns                                               |
| ----- | ---------------------- | ------------------------------ | ---------------------------------------------------------- |
| 1     | `lab-unifi`            | `infra/unifi`                  | Lab VLANs, firewall zones and the inter-zone policies.     |
| 2     | `lab-proxmox`          | `infra/proxmox`                | PVE datacenter config, apt, storage, SDN, users.           |
| -     | `lab-truenas`          | `infra/truenas`                | TrueNAS host: datasets, shares, services, API keys.        |
| -     | `lab-cloudflare`       | `infra/cloudflare`             | Cloudflare tunnel and the per-cluster DNS tokens.          |
| -     | `lab-aws-foundation`   | `infra/aws/foundation`         | KMS key, Omni backup bucket, SES identity, IAM users.      |
| 3     | `omni-cluster`         | `clusters/omni/infra/cluster`  | Talos VMs, Talos config, Cilium, Gateway API CRDs.         |
| 4     | `omni-platform`        | `clusters/omni/infra/platform` | LB pool, cert-manager, Gateway, DNS, Dex, CSI, Omni.       |
| 5     | `omni-config`          | `clusters/omni/infra/config`   | The Proxmox infra provider's workload on the Omni cluster. |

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
| `omni-config`        | `infraProviderKey` (from `omnictl`, see below)       |

Replace the `PLACEHOLDER` values in each `Pulumi.prod.yaml` (`aws:profile`, and `<org>` in the `clusterStack`, `foundationStack`, `cloudflareStack`, `truenasStack` and `proxmoxStack` references).

```sh
sh clusters/omni/infra/platform/generate-etcd-key.sh |
  pulumi config set --secret etcdEncryptionKey
```

The key also lands in Parameter Store (`/lab53/omni/omni/etcd-encryption-key`) and, until P7.3 deletes it (`docs/openbao-runbook.md`, section Retiring Secrets Manager), in AWS Secrets Manager (`lab53/omni/omni/etcd-encryption-key`). Losing it loses Omni's data, so keep a copy.

`omni-platform` needs no hand-made API tokens. It reads the cert-manager DNS token (`omniCertManagerApiToken`, scoped to DNS Write and Zone Read on `lab53.net`) from `lab-cloudflare` and the CSI driver's API key (`omniApiKeyValue`) from `lab-truenas`, through `cloudflareStack` and `truenasStack`. Both are dedicated to Omni, so either can be rotated or revoked without touching cluster0. Apply those two stacks first; the AWS KMS secrets provider on `lab-cloudflare` needs a live AWS session.

## Bring-up

1. `lab-unifi`, then `lab-proxmox`, then `lab-aws-foundation` (it needs only AWS credentials, and `omni-platform` reads the backup bucket and key from it). Also `lab-cloudflare` and `lab-truenas`, which hold the Omni DNS token and the CSI API key that `omni-platform` reads.
2. `omni-cluster`. Talos boots from the factory image, gets its reserved address, and Pulumi applies the config, bootstraps and installs Cilium. Nodes are `NotReady` until Cilium runs.
3. `omni-platform` with `omniEnabled: "false"`. This brings up the LB pool, cert-manager, the Gateway, DNS, Dex and the TrueNAS CSI driver with its `truenas-iscsi` StorageClass.
4. Check the driver, then set `omniEnabled: "true"` and run `omni-platform` again: the `truenas-csi` pods are Ready on every node and `kubectl get csidrivers csi.truenas.io` exists. Omni's PVC binds to a new zvol on the NAS. Once the volume works, step 3 and this one could be a single run; they are two so the first-run checks below fail before Omni is waiting on them.
5. `omni-config`. It runs the Proxmox infrastructure provider in `omni-infra-provider` with a Proxmox API token (from `lab-proxmox`) and the provider's Omni key (stack config `infraProviderKey`). It never calls Omni's API: Omni's own objects are applied with `omnictl` (see `../resources/README.md`). Register the provider and set its key before the first apply:

   ```sh
   omnictl infraprovider create proxmox |
     awk -F= '/^OMNI_SERVICE_ACCOUNT_KEY=/ {sub(/^[^=]*=/, ""); printf "%s", $0}' |
     pulumi -C clusters/omni/infra/config config set --secret infraProviderKey
   ```

Log in at `https://omni.int.lab53.net` through Dex, which offers the authentik SSO connector and the break-glass user `aaron@lab53.net`. The password of the break-glass user is a Pulumi output: `pulumi stack output --show-secrets dexAdminPasswordOutput` in `omni-platform`. After the first install apply the SSO label rules (`omnictl apply -f clusters/omni/resources/label-rules.yaml`, see `../resources/README.md`); without them an SSO user is created with no role.

## Verify on first run

- **Talos ingress firewall.** Apply with `--mode=try` if you change it by hand. The rules assume pods reach the API server on the node address (hence the pod and service subnets on `6443`). The Gateway reaches the nodes through its VIPs, so `443/tcp` and the SideroLink WireGuard port need rules too (verified: without them the VIP times out).
- **Talos provider limits.** The Talos Pulumi provider bundles Talos 1.13 machinery, so it rejects newer-style documents such as `KubeProxyConfig` and `KubeFlannelCNIConfig`. `disableDefaultNetworking()` uses the long-standing `cluster.network.cni` and `cluster.proxy` fields instead. Talos already exempts `kube-system` in PodSecurity, so the patch must not list it again, or kube-apiserver refuses to start.
- **Cilium Gateway on Talos.** Verified: it works without `bpf.tproxy`. A pod that calls a Gateway hostname (Omni to Dex, the infra provider to Omni) has its egress checked against the real backend pods at the proxy, so its `CiliumNetworkPolicy` must allow those pods and port (the symptom is `403 Access denied`). `ingress` and `world` alone are not enough.
- **Gateway address.** `spec.addresses` and the `lbipam.cilium.io/ips` annotation must match the Cilium 1.20 documentation; the pool and L2 policy are in `platform/load-balancer.ts`.
- **Omni etcd listener.** Verified: Omni binds `https://0.0.0.0:2379` and the backup job reaches `omni-etcd:2379` over mTLS and uploads a snapshot to the bucket.
- **kubelet-serving-cert-approver** runs in its own namespace under the cluster-wide `restricted` Pod Security default; label that namespace if the pod is rejected.
- **iSCSI on Talos.** The kubelet runs in its own container and does not see the host's `/etc/iscsi`, which the `iscsi-tools` extension creates. `machine.kubelet.extraMounts` in `nodePatch` bind-mounts it, or the `truenas-csi-node` pods stay in `ContainerCreating`. If a volume attaches but never mounts, check `iscsiadm` resolves on the host (`/usr/local/sbin`) and that the nodes reach the NAS on 3260. The TrueNAS API must also answer on 443 from the `omni` zone. Verified with a throwaway PVC and pod. The `Retain` class leaves the zvol and its iSCSI target on the NAS to delete by hand.

## Proxmox infra provider credentials

The provider holds two credentials, and neither is a password a person types.

- **To Proxmox:** an API token for `omni-provider@pve` (`lab-proxmox`, `omniInfraTokenId` and `omniInfraTokenSecret`). The user has no password, so the token is its only way in. It expires 90 days after creation. Rotate it with `pulumi up --replace <urn of the TokenLegacy>` in `infra/proxmox`, then `pulumi up` in `omni-config`, which restarts the pod (the Deployment carries a checksum of its credentials).
- **To Omni:** the infra provider key in `omni-config`'s `infraProviderKey`, issued by Omni. It lasts a year by default. Renew it and store it the same way as at registration, then `pulumi up` in `omni-config`:

  ```sh
  omnictl infraprovider renewkey proxmox |
    awk -F= '/^OMNI_SERVICE_ACCOUNT_KEY=/ {sub(/^[^=]*=/, ""); printf "%s", $0}' |
    pulumi -C clusters/omni/infra/config config set --secret infraProviderKey
  ```

Proxmox's OpenID realm cannot replace either: it only offers the browser authorization-code login, and the API accepts only tickets and API tokens.

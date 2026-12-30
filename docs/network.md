# Network: zones, policies and flows

Status: the UniFi rules in section 2 are applied. The Cilium policies (sections 3 to 5) are enforced in every app namespace of the platform cluster, delivered by Flux. Tested on the live platform cluster (Cilium 1.20.4, Talos, kube-proxy replacement, WireGuard): the behaviours named TESTED below. Pending: narrowing the admin rules.

Two layers decide whether a packet gets through. UniFi zone policies (`infra/unifi/policies.ts`, Pulumi) govern traffic between VLANs. Cilium policies (`packages/k8s/network-policy.ts`, delivered by Flux) govern traffic between pods and from pods to the world on the platform cluster. A flow between clusters needs both layers to allow it.

## 1. Zones, VLANs and VIPs

Each VLAN is a UniFi zone of the same name, and a lab VLAN `N` is `10.53.N.0/24`. Addresses come from `site.network` in `site.ts`; `internal` (the LAN, `192.168.0.0/16`, includes the NAS `192.168.53.120` and the admin workstation `192.168.1.40/32`) and `external` (the internet) are UniFi's built-in zones.

| VLAN | Zone             | Holds                               | VIPs and load balancers                                                                                |
| ---- | ---------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 10   | lab-mgmt         | Proxmox VE nodes `.21` to `.23`     | none                                                                                                   |
| 20   | omni             | Omni cluster, nodes `.21` to `.23`  | API `10.53.20.10`, Omni Gateway `.50` (HTTPS), SideroLink WireGuard `.51` (UDP)                        |
| 30   | platform         | platform cluster                    | API `10.53.30.10`, internal Gateway `.50` (LAN and downstream), external Gateway `.51`                 |
| 40   | internal-cluster | internal workload cluster           | API `10.53.40.10`, internal Gateway `.50` (LAN, platform checks and the external-cluster rustnzb path) |
| 50   | external-cluster | externally exposed workload cluster | API `10.53.50.10`, internal Gateway `.50` (LAN, platform checks), external Gateway `.51` (cloudflared) |

The platform Gateways are Cilium Gateways in the `gateways` namespace. `.50` serves every `*.lab53.net` and `*.int.lab53.net` host (zot, authentik, Gatus, Grafana); `.51` is reached only by cloudflared, through the in-cluster Service `cilium-gateway-external.gateways.svc`. There is no third VIP for downstream clusters: they use `10.53.30.50:443`, and the mirror host is `zot.int.lab53.net` (needs real DNS before a downstream node boots), the OIDC issuer `auth.lab53.net`. The firewall cannot tell zot, forward auth and the OIDC back-channel apart on that address, so the tightening is at L7 (zot is read-only), in the cluster (section 3) and, later, workload identity (mTLS or SPIFFE).

Cluster pod and service CIDRs (`clusters/platform/cluster.ts`): `10.60.0.0/16` and `10.61.0.0/16`; the internal cluster uses `10.62.0.0/16` and `10.63.0.0/16`, the external cluster `10.64.0.0/16` and `10.65.0.0/16`.

## 2. Allowed flows

### UniFi layer (`infra/unifi/policies.ts`)

Every rule is an ALLOW between two zones; return traffic is allowed automatically except towards `external`. Rules apply per port, so a row with several ports is one rule each.

| Rule                                                            | From                                         | To                                           | Ports                                     | Reason                                                                                      |
| --------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| `admin-to-pve`                                                  | admin workstation (internal)                 | PVE nodes (lab-mgmt)                         | TCP 8006, 22                              | Proxmox UI, API and shell                                                                   |
| `admin-to-omni`                                                 | admin workstation                            | omni API VIP and nodes                       | TCP 6443, 50000                           | kubectl and talosctl against the Omni cluster                                               |
| `admin-to-<zone>`                                               | admin workstation                            | platform, internal-cluster, external-cluster | TCP 6443, 50000                           | kubectl and talosctl against each Omni-managed cluster                                      |
| `lan-to-omni-gateway`                                           | internal                                     | Omni Gateway `10.53.20.50`                   | TCP 443                                   | Omni UI, Dex, `omnictl`                                                                     |
| `lan-to-omni-wireguard-50180`                                   | internal                                     | `10.53.20.51`                                | UDP 50180                                 | SideroLink for machines on the LAN                                                          |
| `omni-to-pve-api`                                               | omni                                         | PVE nodes                                    | TCP 8006                                  | Omni's Proxmox infrastructure provider                                                      |
| `omni-to-nas`                                                   | omni                                         | NAS                                          | TCP 443, 3260, 2049, 111                  | CSI API, iSCSI, NFS                                                                         |
| `omni-to-internet`                                              | omni                                         | external                                     | all                                       | images, charts, ACME, AWS                                                                   |
| `omni-to-platform-gateway`                                      | omni                                         | platform Gateway `10.53.30.50`               | TCP 443                                   | Dex reaches authentik (`auth.lab53.net`) for SSO                                            |
| `platform-to-nas`                                               | platform                                     | NAS                                          | TCP 443, 3260, 2049, 111                  | truenas-csi API, iSCSI volumes, restic-server NFS                                           |
| `platform-to-pve-api`                                           | platform                                     | PVE nodes (lab-mgmt)                         | TCP 8006                                  | external-cert-deployer pushes certificates to the Proxmox API                               |
| `lan-to-platform-gateways`                                      | internal                                     | platform internal Gateway `.50`              | TCP 80, 443                               | browsers reaching apps; the external Gateway `.51` is not reachable from the LAN            |
| `internal-cluster-to-platform-gateway`                          | internal-cluster                             | `10.53.30.50`                                | TCP 443                                   | mirror pulls, forward auth, OIDC back-channel                                               |
| `external-cluster-to-platform-gateway`                          | external-cluster                             | `10.53.30.50`                                | TCP 443                                   | same                                                                                        |
| `internal-cluster-to-nas`                                       | internal-cluster                             | NAS                                          | TCP 443, 3260, 2049, 111                  | truenas-csi API, iSCSI volumes, NFS media and restic-server                                 |
| `external-cluster-to-nas`                                       | external-cluster                             | NAS                                          | TCP 443, 3260, 2049, 111                  | truenas-csi API, iSCSI volumes, NFS (Immich's library, Jellyfin's media) and restic-server  |
| `lan-to-external-gateway`                                       | internal                                     | external-cluster Gateway `10.53.50.50`       | TCP 80, 443                               | browsers reaching the public apps by their public names (no Cloudflare body cap)            |
| `platform-to-external-api`                                      | platform                                     | external-cluster API VIP `10.53.50.10`       | TCP 6443                                  | the platform's ESO pushes the OpenBao tokens                                                |
| `platform-to-external-gateway`                                  | platform                                     | `10.53.50.50`                                | TCP 443                                   | Gatus route checks                                                                          |
| `lan-to-internal-gateway`                                       | internal                                     | internal-cluster Gateway `10.53.40.50`       | TCP 80, 443                               | browsers and cluster0's bookorbit reaching the internal apps                                |
| `platform-to-internal-api`                                      | platform                                     | internal-cluster API VIP `10.53.40.10`       | TCP 6443                                  | the platform's ESO pushes the OpenBao tokens                                                |
| `platform-to-internal-gateway`                                  | platform                                     | `10.53.40.50`                                | TCP 443                                   | Gatus route checks                                                                          |
| `external-cluster-to-internal-gateway`                          | external-cluster                             | `10.53.40.50`                                | TCP 443                                   | bookorbit (public cluster) calls rustnzb's `/api` with a Pulumi-owned key                   |
| `internal-cluster-to-nntps`                                     | internal-cluster                             | external                                     | TCP 563                                   | rustnzb's Usenet providers                                                                  |
| `<zone>-to-omni-gateway`                                        | platform, internal-cluster, external-cluster | Omni Gateway `.50`                           | TCP 443                                   | Talos nodes talk to Omni                                                                    |
| `<zone>-to-omni-wireguard-50180`                                | the same three                               | `10.53.20.51`                                | UDP 50180                                 | SideroLink                                                                                  |
| `<zone>-to-internet-<port>` and `<zone>-to-internet-udp-<port>` | the same three                               | external                                     | TCP 443, 587, 7844, 53, 4460; UDP 53, 123 | images, ACME, AWS, SES SMTP, Cloudflare tunnel, DNS checks, Talos NTS time sync (4460), NTP |
| `<zone>-to-internet-default-deny`                               | the same three                               | external                                     | all                                       | BLOCK, evaluated after the allows above (see section 6)                                     |
| `lab-mgmt-to-internet`                                          | lab-mgmt                                     | external                                     | all                                       | PVE updates, NTP                                                                            |

`tv-ad-block` and `roku-ad-block` are BLOCK rules for two LAN devices and unrelated to the clusters.

TESTED from a pod of the external cluster in an exempt namespace (only UniFi decides): the zone reaches `10.53.30.50:443`, `10.53.40.50:443`, the NAS on 443, Omni's Gateway on 443 and the internet on 443; it does not reach Proxmox (`10.53.10.21:8006`), the admin workstation, other LAN hosts, Omni's API, the platform's API or external Gateway `.51`, the internal cluster's API, cluster0's Gateway and API, the NAS on 22, or the internet on 80 and 8080. The one exception that cannot be closed is the UniFi gateway `192.168.1.1:443`, which every zone reaches by default and which `external-dns-int` uses.

### Cilium layer (platform cluster, declared in `clusters/platform/apps/*.ts`)

Peers: the Gateway is the `ingress` entity and arrives on the pod port, not the Service port; the API server is the `kube-apiserver` entity on 6443; "internet" is `0.0.0.0/0` except `10/8`, `172.16/12`, `192.168/16` and `169.254/16`.

| Namespace        | Source                                                                          | Destination                                                                                                                                                                                   | Ports                  | Reason                                                                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| all (global)     | every pod outside kube-system and flux-system                                   | kube-dns                                                                                                                                                                                      | UDP and TCP 53         | name resolution (`dns` policy, see section 3)                                                                                                                 |
| zot              | Gateway                                                                         | zot                                                                                                                                                                                           | TCP 5000               | mirror and UI via the internal Gateway                                                                                                                        |
| zot              | Gatus                                                                           | zot                                                                                                                                                                                           | TCP 5000               | health check                                                                                                                                                  |
| zot              | zot                                                                             | internet                                                                                                                                                                                      | TCP 443                | pull-through sync from the five registries                                                                                                                    |
| authentik        | Gateway                                                                         | authentik server                                                                                                                                                                              | TCP 9000               | login, forward auth, OIDC                                                                                                                                     |
| authentik        | Gatus                                                                           | authentik server                                                                                                                                                                              | TCP 9000               | health check                                                                                                                                                  |
| authentik        | server, worker                                                                  | authentik Postgres (same namespace)                                                                                                                                                           | TCP 5432               | `flows`: database                                                                                                                                             |
| authentik        | server, worker                                                                  | API server; `email-smtp.*.amazonaws.com`, `*.goauthentik.io`                                                                                                                                  | TCP 6443; TCP 587, 443 | outpost management; SES SMTP; version checks                                                                                                                  |
| authentik        | push-token-refresher (CronJob)                                                  | API server                                                                                                                                                                                    | TCP 6443               | mints the pusher tokens and writes `push-<cluster>-token`                                                                                                     |
| authentik, gatus | VolSync mover pods (label `lab53.net/backup-mover`)                             | restic-server                                                                                                                                                                                 | TCP 8000               | backups of authentik and Gatus data                                                                                                                           |
| restic-server    | VolSync movers, Gatus                                                           | restic-server                                                                                                                                                                                 | TCP 8000               | only those two may reach the repository                                                                                                                       |
| gatus            | Gateway                                                                         | Gatus                                                                                                                                                                                         | TCP 8080               | status page                                                                                                                                                   |
| gatus            | Gatus                                                                           | Gatus Postgres (same namespace)                                                                                                                                                               | TCP 5432               | `flows`: database                                                                                                                                             |
| gatus            | Gatus                                                                           | apprise 8000, authentik 9000, cert-manager webhook 10250, trust-manager 6443, external-secrets webhook 10250, restic-server 8000, volsync metrics 8443, zot 5000, vmsingle 8428, Grafana 3000 | as listed              | the checks                                                                                                                                                    |
| gatus            | Gatus                                                                           | any address (`world` entity)                                                                                                                                                                  | any                    | public and LAN check targets (broad on purpose, see section 5)                                                                                                |
| apprise          | Gatus, vmalertmanager, bookkeeper                                               | apprise                                                                                                                                                                                       | TCP 8000               | health check; alert delivery                                                                                                                                  |
| apprise          | apprise                                                                         | `api.pushover.net`, `email.*.amazonaws.com`                                                                                                                                                   | TCP 443                | notifier APIs (Pushover, SES)                                                                                                                                 |
| bookkeeper       | bookkeeper (CronJob)                                                            | `api.github.com`; apprise                                                                                                                                                                     | TCP 443; TCP 8000      | repository scan; notice digests                                                                                                                               |
| cert-manager     | controller                                                                      | API server; `acme-v02.api.letsencrypt.org`, `acme-staging-v02.api.letsencrypt.org`, `api.cloudflare.com`                                                                                      | TCP 6443; TCP 443      | ACME DNS-01 against Cloudflare and Let's Encrypt                                                                                                              |
| cert-manager     | cainjector, webhook                                                             | API server                                                                                                                                                                                    | TCP 6443               | CA injection, webhook                                                                                                                                         |
| cert-manager     | `host`, `remote-node`, `kube-apiserver`; Gatus                                  | webhook                                                                                                                                                                                       | TCP 10250              | admission calls; health check                                                                                                                                 |
| cert-manager     | `host`, `remote-node`, `kube-apiserver`; Gatus                                  | trust-manager                                                                                                                                                                                 | TCP 6443               | admission calls; health check; trust-manager also egresses to the API server                                                                                  |
| external-secrets | controller                                                                      | API server; `sts.<region>.amazonaws.com`, `ssm.<region>.amazonaws.com` (platform only)                                                                                                        | TCP 6443; TCP 443      | reconcile; AWS STS and Parameter Store for the bootstrap secrets (region from `site.irsa.region`); internal and external reach no AWS endpoint                |
| external-secrets | controller                                                                      | OpenBao pods (`openbao` namespace, `component: server`)                                                                                                                                       | TCP 8200               | `openbao` ClusterSecretStore (Kubernetes auth login and KV reads); ingress declared in `apps/openbao.ts`                                                      |
| openbao          | openbao-refresher job                                                           | OpenBao pods (`component: server`)                                                                                                                                                            | TCP 8200               | Kubernetes auth login, `auth/token/create/downstream-<cluster>`; ingress through the namespace-wide rule in `apps/openbao.ts` plus an explicit refresher rule |
| openbao          | openbao-refresher job                                                           | API server                                                                                                                                                                                    | TCP 6443               | writes the `openbao-token-<cluster>` Secrets in `openbao-tokens`                                                                                              |
| openbao          | openbao-refresher job                                                           | Gatus                                                                                                                                                                                         | TCP 8080               | heartbeat; ingress declared in `apps/gatus.ts`                                                                                                                |
| external-secrets | cert-controller                                                                 | API server                                                                                                                                                                                    | TCP 6443               | webhook certificate                                                                                                                                           |
| external-secrets | `host`, `remote-node`, `kube-apiserver`; Gatus                                  | webhook                                                                                                                                                                                       | TCP 10250              | admission calls; health check                                                                                                                                 |
| cloudflared      | cloudflared                                                                     | Cloudflare tunnel edge `198.41.192.0/24`, `198.41.200.0/24`; `api.cloudflare.com`                                                                                                             | TCP 7844; TCP 443      | Cloudflare tunnel (http2; QUIC times out from this VLAN)                                                                                                      |
| truenas-csi      | controller                                                                      | API server; NAS `192.168.53.120/32`                                                                                                                                                           | TCP 6443; TCP 443      | volume provisioning                                                                                                                                           |
| monitoring       | vmagent                                                                         | vmsingle, vtsingle, vlsingle, Grafana, kube-state-metrics, operator, vmagent, vmalert, vmalertmanager, vmauth                                                                                 | per component          | `flows`: scrapes of the stack                                                                                                                                 |
| monitoring       | vmagent                                                                         | kubelets (`host`, `remote-node`, `kube-apiserver`) 10250; kube-dns 9153                                                                                                                       | as listed              | node and DNS metrics                                                                                                                                          |
| monitoring       | vmalert, vmauth, Grafana                                                        | vmsingle 8428, vlsingle 9428, vtsingle 10428; vmalert and vmauth to vmalertmanager 9093 / vmauth 8427                                                                                         | per component          | `flows`: queries and alert routing                                                                                                                            |
| monitoring       | vmalertmanager                                                                  | apprise                                                                                                                                                                                       | TCP 8000               | alert delivery                                                                                                                                                |
| monitoring       | operator, vmagent, vmalert, vmalertmanager, vmauth, kube-state-metrics, Grafana | API server                                                                                                                                                                                    | TCP 6443               | discovery and reconcile                                                                                                                                       |
| monitoring       | chart hook pod (`victoria-metrics-k8s-stack`)                                   | API server; internet                                                                                                                                                                          | TCP 6443; TCP 443      | install hook                                                                                                                                                  |
| monitoring       | Gateway; Gatus                                                                  | Grafana 3000; vmsingle 8428 (Gatus also Grafana)                                                                                                                                              | as listed              | UI; health checks                                                                                                                                             |
| monitoring       | `host`, `remote-node`, `kube-apiserver`                                         | operator                                                                                                                                                                                      | TCP 9443               | admission calls                                                                                                                                               |
| volsync-system   | volsync controller                                                              | API server                                                                                                                                                                                    | TCP 6443               | reconcile                                                                                                                                                     |
| volsync-system   | Gatus                                                                           | volsync controller                                                                                                                                                                            | TCP 8443               | metrics health check                                                                                                                                          |
| reloader         | reloader                                                                        | API server                                                                                                                                                                                    | TCP 6443               | watches Secrets and ConfigMaps                                                                                                                                |
| kube-system      | snapshot-controller                                                             | API server                                                                                                                                                                                    | TCP 6443               | reconcile (`scope` policy, see section 3)                                                                                                                     |

Downstream clusters (`openbao-client`, plan P3.3): the external-secrets controller (`openbao` ClusterSecretStore, KV reads) and the cert-manager controller (the later vault issuer) each have egress to the platform Gateway VIP `10.53.30.50/32` on TCP 443 (`platformGatewayEgress`, `clusters/<name>/apps/external-secrets.ts` and `cert-manager.ts`) to reach `bao.int.lab53.net`. The platform side needs no new rule: the request comes from outside the cluster, so the OpenBao server's `gateway()` ingress on 8200 (`apps/openbao.ts`) covers it, and the UniFi zone rules already allow the downstream zones to `10.53.30.50:443`. The platform controller's pushes of the token Secrets use the existing egress to the internal and external API VIPs (`internalApiEgress`, `externalApiEgress`).

Downstream token check (plan P3.4): the pod `app: openbao-token-check` in `openbao-token` on the internal and external clusters (CronJob `openbao-token-check`, every 10 minutes) has egress to the API server (6443, to read the `openbao` ClusterSecretStore) and to the platform Gateway VIP on TCP 443 (`platformGatewayEgress`), for `bao.int.lab53.net` (`auth/token/lookup-self`) and `status.int.lab53.net` (the Gatus heartbeat; an internal-only HTTPRoute `gatus-downstream` on the platform's internal Gateway, because `status.lab53.net` resolves to Cloudflare). The platform side needs no new rule: Gatus already allows `gateway()` ingress on 8080 and OpenBao's server allows it on 8200.

Exempt apps (no pods): `limit-ranges`, `gateways` (the Envoy proxies run in `kube-system`), `network-policy`.

## 3. Cluster-wide default-deny

`clusters/platform/apps/network-policy.ts` renders two `CiliumClusterwideNetworkPolicy` objects:

- `default-deny` selects every pod that has a namespace and whose namespace is not in `exemptNamespaces` (`kube-system`, `flux-system`), with empty ingress and egress rules. That denies every connection, including between pods of one namespace.
- `dns` selects the same pods and allows egress to kube-dns on port 53 with a DNS rule `*`. It sets `enableDefaultDeny` to false, so it never denies by itself; it also makes Hubble log the names the pods query (the input for the FQDN lists).

Both selectors carry an `Exists` expression on the namespace label next to the `NotIn`. `NotIn` alone also matches endpoints with no namespace label: Cilium's own `reserved:ingress` proxy endpoint and the `reserved:health` endpoint. Selecting those made every request through the Gateways return `403 Access denied` and broke node health probes (found and fixed during rollout; `packages/flux/flux.test.ts` asserts the expression).

Each app declares `network: { allow, flows? }` or `network: { exempt: "<reason>" }` (`NetworkSetting`, `packages/k8s/network-policy.ts`); with no declaration the Flux render fails (`packages/flux/network.ts`). A declaration becomes one `CiliumNetworkPolicy` per allow, in the app's namespace. A chart-only app gets a `network-policy.yaml` beside its chart so its Kustomization names do not change (a rename would prune and reinstall the HelmRelease).

`kube-system` and `flux-system` are exempt: the Cilium agents, Envoy proxies, kube-dns and the Flux controllers live there. `snapshot-controller` also runs in `kube-system`, so it sets `scope` (a label selector). A declaration with a `scope` renders its own default-deny and DNS policy for just those pods, and `scope` narrows every allow of that declaration to the same pods. Without the narrowing an allow with no `pods` selects the whole namespace, which gave CoreDNS an egress default-deny and dropped its upstream queries (found and fixed during rollout; `packages/k8s/network-policy.test.ts` asserts it).

The policies were rolled out namespace by namespace through Flux (a temporary `stagedNamespaces` list rendered a namespace's policies inert until its turn, then was removed). Cilium policy audit mode is not used (see `packages/omni/README.md`).

What the TESTED runs established:

- Under default-deny, kubelet probes still work, so a pod stays Ready.
- A namespace not excluded from the global policy is denied everything, including a pod in the same namespace, the internet and DNS until the `dns` allow exists. The `dns` allow restores name resolution only.
- Gateway traffic reaches pods with the `ingress` entity as source, on the pod port (zot 5000, Gatus 8080, authentik 9000).
- API-server webhook calls arrive from `host`, `remote-node` or `kube-apiserver` (cert-manager webhook 10250, trust-manager 6443, external-secrets webhook 10250, VM operator 9443). Pods reach the API server as `kube-apiserver` on 6443, and kubelet scrapes match `host`, `remote-node` and `kube-apiserver`.
- `toFQDNs` works: allowed names and patterns were reachable, other names and the same addresses by IP were blocked. `enableDefaultDeny: { egress: false }` with a DNS rule `*` keeps traffic open and logs DNS queries and answers.

## 4. Denied on purpose

UniFi (no allow rule, so the zone pair is blocked):

- Downstream zones (internal-cluster, external-cluster) reach the platform only at `10.53.30.50:443`: not the external Gateway `.51`, not the API VIP, not nodes, not restic-server or apprise. The two downstream zones do not reach each other, with one exception: external-cluster reaches the internal cluster's Gateway `10.53.40.50:443`, for rustnzb's `/api` (the API key is the only credential; SPIFFE mTLS is meant to replace it).
- The platform zone reaches the LAN only at the NAS and the PVE API (8006, `lab-mgmt`); it has no path to the admin workstation or any other LAN host. It reaches the UniFi gateway `192.168.1.1` on 443 and 53 because UniFi allows a custom zone to the built-in Gateway zone by default (TESTED).
- Only the admin workstation `192.168.1.40` reaches the API and Talos ports of any cluster.

Cilium:

- Any pod-to-pod connection not declared, including inside a namespace.
- Any egress not declared. The `internet()` peer excludes private and link-local ranges, so no pod reaches the LAN, the NAS (except truenas-csi) or other VLANs by that rule. authentik, external-secrets, cert-manager, cloudflared and apprise reach only the hosts they name (`fqdns`); the public internet by address is refused for them (TESTED with `verify-network`).
- Ingress to restic-server from anything but VolSync movers and Gatus.
- Writes to zot: it is anonymous and read-only (`accessControl`, `anonymousPolicy: ["read"]`); uploads, pushes and deletes return 401, and only the sync extension writes. TESTED: before the change an anonymous client could list, upload, push and delete; after, reads and pull-through of the five prefixes work and the writes are refused.

## 5. Known gaps

- **A request through a Gateway is policed as client to backend pod, not client to Gateway.** A plain TCP connect to the Gateway Services and VIPs (`.50`, `.51`, `cilium-gateway-*.gateways.svc`) is not stopped by a pod's egress default-deny, but Envoy then answers `403 Access denied` unless the client pod's egress allows the backend pods and the backend's ingress allows the client pod (TESTED: a pod with cloudflared's labels got 403 for `status.lab53.net` until both sides were declared, and `entities: ingress` or `world` egress made no difference). Traffic that comes from outside the cluster (the LAN to `.50`) is covered by the backend's `gateway()` ingress alone. So every app reachable through the tunnel needs an ingress rule from cloudflared on its port and cloudflared needs an egress rule to its pods: today Gatus (8080) and authentik (9000). Gatus works the same way for the apps it checks. Kube-system pods are exempt, which hides the problem in a quick test.
- **Broad rules for zot, Gatus and the monitoring chart hook.** zot has egress to the whole public internet on 443 (it syncs from five registries whose CDN hosts change), the hook pod likewise, and Gatus egress to any address, because its checks target public hosts and LAN appliances. authentik, external-secrets, cert-manager, cloudflared and apprise are restricted to the hosts seen in the DNS capture (`toFQDNs`); a new upstream host they need must be added to `clusters/platform/network.ts`, and a missing one shows up as a connection timeout, not a DNS failure. DNS queries themselves are not name-restricted, so a pod could still tunnel data through kube-dns.
- **Admin access is zone-wide.** The admin workstation reaches 6443 and 50000 on every node of a managed zone, not only the API VIP and known nodes, because the nodes get DHCP addresses. Narrowing needs DHCP reservations (undecided; section 6).
- **No workload identity.** The firewall and the Cilium policies identify pods and addresses, not callers; `10.53.30.50:443` serves zot, forward auth and the OIDC back-channel alike. mTLS or SPIFFE is intended later.
- **Grafana's update check** to grafana.com is denied (it only logs).

## 6. UniFi egress policy

Applied (Pulumi, `infra/unifi/policies.ts`): the LAN rule to the platform no longer includes the external Gateway `.51` (the tunnel reaches it through the in-cluster Service), and each managed zone reaches the internet only on the ports in section 2, followed by a BLOCK rule. TESTED on the platform zone: TCP 443 and 53 and UDP 53 work, TCP 80, 8080, 853, 2053 and 8443 to `1.1.1.1` are refused, nodes stay Ready, an image no node had pulls, zot syncs five registries cold, the cloudflared tunnel keeps 4 connections per pod, the LAN reaches `10.53.30.50` and not `.51`. The same rules are generated for `internal-cluster` and `external-cluster` (`managedClusterRules`); both clusters boot, pull images and run their tunnel (external) behind them (TESTED).

What the verification found:

- The default for a custom zone to `external` is allow, so the allow list alone did nothing. The BLOCK rule is what restricts.
- UniFi evaluates zone policies by an index it assigns in creation order and the provider cannot set. The BLOCK rule `dependsOn` every allow of its zone pair, and its description carries a hash of that allow set with `replaceOnChanges`, so adding or removing a port replaces the BLOCK rule and it is recreated after the allows. Do not create an allow rule for these zone pairs outside `policyRules`.
- A rule change takes tens of seconds to reach the gateway; wait before testing.

Rollback: revert the commit and run `pulumi up` in `infra/unifi` from the admin workstation (the LAN is not behind these rules). To open egress at once, delete the three `*-to-internet-default-deny` policies in the UniFi UI.

Not done: the admin rules stay zone-wide (nodes use DHCP, so narrowing 50000 needs reservations).
A new cluster needs its own UniFi rules for anything beyond Omni, the platform Gateway and the internet (for example NAS iSCSI), and its own Cilium declarations. A cluster that sets `networkPolicy` in its `ClusterDefinition` gets the same builder, the render-time requirement and, by copying `apps/network-policy.ts`, the same global policies.

## 7. Add a flow

The helpers are in `packages/k8s/network-policy.ts`; shared platform peers (Gatus, vmagent, apprise, restic-server, VolSync movers, NAS API) are in `clusters/platform/network.ts`. Edit the app's `network` and run `bun run render-flux platform <outdir>`: it fails for a missing declaration.

**Pod to pod in one namespace: `flows`.** Written once, expanded to an egress rule on the source and an ingress rule on the destination (authentik, `clusters/platform/apps/authentik.ts`):

```ts
flows: [
  {
    name: "server-to-postgres",
    from: { "app.kubernetes.io/component": "server" },
    to: { app: "authentik-postgres" },
    ports: tcp(5432),
  },
],
```

**Across namespaces: both sides.** The caller declares egress and the callee declares ingress, each in its own app. Gatus to zot: in `apps/gatus.ts` the egress is `{ peer: pods("zot", { app: "zot" }), ports: tcp(5000) }`, and in `apps/zot.ts` the ingress is

```ts
allow: [
  {
    name: "main",
    ingress: [
      { peer: gateway(), ports: tcp(5000) },
      { peer: gatusPods, ports: tcp(5000) },
    ],
    egress: [internetHttps],
  },
],
```

Omitting either side blocks the flow once both namespaces are enforced. `pods(namespace, labels)` names a peer in one namespace, `podsAnywhere(labels)` in any (the VolSync movers).

**Egress to the internet.** For a few known hosts use `fqdns(names, patterns)` (egress only; the global `dns` policy lets Cilium learn the addresses). It suits short connections that resolve the name each time (ESO, cert-manager). A long-lived client that caches addresses does not: cloudflared kept dialing edge addresses Cilium had stopped allowing after its DNS answers aged out, so its tunnel egress is the published edge ranges instead (`clusters/platform/network.ts`, used by `apps/cloudflared.ts`):

```ts
const cloudflareTunnelEgress: NetworkRule[] = [
  {
    peer: cidrs("198.41.192.0/24", "198.41.200.0/24"),
    ports: tcp(7844),
  },
  { peer: fqdns(["api.cloudflare.com"]), ports: tcp(443) },
];
```

Cilium's `*` in a pattern matches one DNS label (`email-smtp.*.amazonaws.com`, `*.goauthentik.io`). Find the names an app queries from a Hubble DNS capture (`hubble observe --protocol dns -o json`, the `l7.dns.query` field) after driving the behaviour you need. When the hosts are many or change (zot's registry CDNs), use the `internet()` peer instead: public addresses only, on the ports the app needs.

A host on the LAN needs `cidrs("<ip>/32")` (as `nasApiEgress` does) and a UniFi rule if it is in another zone. Other peers: `gateway()`, `apiServer()` with `apiServerEgress()`, `webhookCallers()`, `entities(...)`.

**Exempt an app.** Only when it runs no pods or cannot be selected, and always with a reason (an empty reason fails the render):

```ts
const network: NetworkSetting = {
  exempt: "renders only LimitRange objects and runs no pods",
};
```

A scoped declaration (`scope`) is needed only for a namespace that is exempt from the global policy.

## 8. Verify

- `bun run tools/audit-network-flows.ts <hubble-json-dir> [--cluster platform]` replays captured Hubble flows against the declared policies, offline, and lists what would be dropped. Capture per node (the agents run Hubble without a relay):

  ```bash
  kubectl -n kube-system exec <cilium pod> -c cilium-agent -- \
    hubble observe --follow --protocol tcp --tcp-flags SYN -o json
  ```

  and the same with `--protocol udp`. Drive real traffic (a Gatus run, a Flux reconcile, a backup, a pull through zot) while capturing. The audit treats every non-exempt namespace as default-deny and approximates an `fqdns` peer by any public address.

- `bun run verify-zot-access [--url <base>] [--resolve <ip>]` is an anonymous client against the mirror: reads and pull-through of every prefix must succeed, uploads, pushes and deletes must be refused. Run it after any zot or Gateway change.

- `bun run verify-network` (`tools/verify-network.ts`) runs throwaway pods in the cluster and asserts the matrix: baseline denies from a fresh namespace, each declared pod-to-pod flow (a pod with the source labels connects, an unlabelled one does not) and the internet rules (1.1.1.1:443 reachable, the NAS not). It sends TCP connects only. Run it after any policy change, together with a check that Gatus shows only the three known LAN route failures and the Flux Kustomizations are Ready.

## 9. Roll back

Policies are owned by Flux and never applied by hand.

- Revert the PR. Flux applies it on the next poll, about two minutes.
- To act faster, `flux suspend kustomization <app>` and delete the policies by hand (`kubectl delete cnp -n <namespace> --all`; for the cluster-wide ones, `kubectl delete ccnp default-deny`), then revert and `flux resume`.
- The UniFi layer is Pulumi: revert the change in `infra/unifi/policies.ts` and run `pulumi up`.

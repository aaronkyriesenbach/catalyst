# S5: zot on the platform cluster and downstream pull-through with TLS

Date 2026-12-13. zot v2.1.24, Cilium 1.20.4 Gateway, Talos 1.14.5 / Kubernetes 1.37.3 then 1.37.4, Omni v1.13.3.

## Question

Can zot serve behind the Cilium Gateway, and can a downstream cluster pull every image, including Talos's own, through it over TLS with the internal CA?

## Setup

- zot on `spike-plat` with `clusters/cluster0/apps/zot/config.json` unchanged (on-demand sync for the five registries in `site.mirror.prefixes`, destinations `/docker`, `/ghcr`, `/quay`, `/k8s`, `/dragonfly`), data on an `emptyDir`, behind the wildcard HTTPS listener of the platform `external` Gateway as `zot.spike.test` (S4's Gateway and CA).
- `spike-wl` Omni template (`spike-wl-template.yaml`) with a cluster-wide config patch (`registry-mirrors.yaml`) of Talos 1.14 documents: one `RegistryMirrorConfig` per registry with the endpoint `https://zot.spike.test/v2/<prefix>` and `overridePath: true`, a `RegistryTLSConfig` for `zot.spike.test` holding the CA, and a `StaticHostConfig` mapping the name to the platform VIP (this lab has no DNS for `spike.test`). A `Workers` machine set was added later to watch a node join with the patch already in its configuration.
- Clients: a `crane` pod (pull and push through the Gateway) and ordinary pods (containerd pulls).

## Results

| Claim                                                                                       | Status    | Evidence                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| zot runs behind the Gateway with TLS from the internal CA                                   | TESTED    | `crane` with `SSL_CERT_FILE` set to the CA: `crane catalog` and pulls succeed over HTTPS                                                                                                                                                                                                               |
| On-demand pull-through works for all five registries                                        | TESTED    | `docker/library/busybox` 1.5 s, `ghcr/project-zot/zot` 6.1 s, `k8s/pause` 1.1 s, `quay/jetstack/cert-manager-webhook` 2.7 s, `dragonfly/dragonflydb/dragonfly` 5.5 s on a cold cache; zot logs `successfully synced image`; a second pull is local                                                     |
| Large layers through the Gateway                                                            | TESTED    | 1.5 GiB random layer pushed in 41 s (`crane append`) and pulled back (1.57 GB); no body-size, timeout or reset error at default Gateway settings                                                                                                                                                       |
| HTTP/2 on the Gateway                                                                       | TESTED    | not negotiated (see S4); registry traffic works over HTTP/1.1                                                                                                                                                                                                                                          |
| containerd pulls go through zot after the Talos patch                                       | TESTED    | fresh pods for `docker.io/library/nginx`, `registry.k8s.io/e2e-test-images/agnhost`, `ghcr.io/project-zot/zot-minimal`, `quay.io/jetstack/cert-manager-acmesolver` and `docker.dragonflydb.io/dragonflydb/dragonfly`: zot logs show `GET /v2/<prefix>/...?ns=<registry>` for each and the pods ran     |
| The patch applies to a running node without a reboot                                        | TESTED    | the template sync added the config patch; pulls used the mirror a minute later and the node stayed `Ready`                                                                                                                                                                                             |
| Talos's own system images (kubelet) go through the mirror                                   | TESTED    | upgrading `spike-wl` from Kubernetes 1.37.3 to 1.37.4 made both nodes pull `ghcr.io/siderolabs/kubelet:v1.37.4`; zot logged `GET /v2/ghcr/siderolabs/kubelet/blobs/...?ns=ghcr.io`                                                                                                                     |
| A node booting for the first time cannot resolve the mirror name through `StaticHostConfig` | TESTED    | on the new worker `[talos] pulling image ghcr.io/siderolabs/kubelet:v1.37.3` tried `https://zot.spike.test/v2/ghcr/...` and failed with `lookup zot.spike.test on 10.53.30.1:53: no such host`, then fell back to ghcr.io and succeeded. The mirror name has to resolve through real DNS at first boot |
| zot unreachable, `skipFallback` unset                                                       | TESTED    | `zot` scaled to 0: a fresh `docker.io/library/redis:7-alpine` pod still started, after 31.8 s (16 MB image), pulled from upstream                                                                                                                                                                      |
| zot unreachable, `skipFallback: true` on the registry                                       | TESTED    | the pod failed with `ErrImagePull ... 503 Service Unavailable` from `https://zot.spike.test/v2/docker/...` and no upstream attempt                                                                                                                                                                     |
| The platform VIP is reachable from the admin LAN once UniFi allows it                       | TESTED    | after the approved `spike-admin-to-sandbox-vips-80/443` policies: 301 on 80, 200 on 443; zot sees the real client IP (`X-Forwarded-For: 192.168.1.40` for a routed client)                                                                                                                             |
| zot storage backend and sizing                                                              | DOCS-ONLY | the spike used `emptyDir`; zot restarted once and lost its cache (it refetched on demand). Not measured under load                                                                                                                                                                                     |

## Gotchas

- The mirror endpoint with `overridePath: true` must include `/v2/<prefix>` (`https://zot.spike.test/v2/docker`); zot sync prefixes become repository path segments (`docker/library/busybox`).
- `RegistryTLSConfig.name` is the hostname of the endpoint (no scheme, no path).
- `StaticHostConfig` was not applied early enough for the first image pull of a new node; do not rely on it. Use DNS for the real mirror name.
- Fallback is the default and works, but a dead zot costs about 30 s on every uncached pull, because containerd retries the mirror before it falls back.
- The `crane:debug` and `zot` images are minimal (zot has no shell); use a sidecar or logs for diagnosis.
- zot's access log shows the Gateway's node IP as `clientIP`, not the pod.
- The zot image used here came from `ghcr.io` directly because the platform pulls upstream. Nothing else in the platform may depend on zot, or a cold start deadlocks.

## Recommendation

Run zot on the platform behind the internal Gateway with TLS from the internal CA, keep the Talos mirror documents in the shared Omni patch for every downstream cluster, and leave `skipFallback` unset so clusters can still start when the platform is down (accepting about 30 s per cold pull while it is). Give the mirror a name in real DNS before any downstream node boots. Distribute the CA through the same patch (`RegistryTLSConfig.ca`), not through trust-manager, because Talos reads it before Kubernetes exists. Back zot with a PVC on a CSI that exists on the platform.

## Open decisions

1. **zot storage backend** (the spike used `emptyDir`; the platform needs a real volume, see S3 for the iSCSI prerequisites) and **sizing** (50 GiB in cluster0 today).
2. **Mirror endpoint override with fallback, or `skipFallback`**: availability against strict mirroring.
3. **How Talos gets the CA**: embedded in the shared patch (tested) versus another channel.
4. **DNS for the mirror name** before nodes boot.
5. **UniFi policy** for each downstream VLAN to the zot VIP on 443 (the spike VLAN is also the platform's, so none was needed except for the admin LAN).
6. **Authentication to zot**: resolved after the spike. zot is anonymous and read-only (`anonymousPolicy: ["read"]`); nothing pushes except its sync extension, and `bun run verify-zot-access` checks it. The downstream UniFi rules in item 5 now exist (`internal-cluster-to-platform-gateway`, `external-cluster-to-platform-gateway`, TCP 443 to `10.53.30.50`). See `docs/network.md`.

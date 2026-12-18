# cluster0 decommission

cluster0 (two k3s VMs, ArgoCD, Traefik, CrowdSec, kube-vip) was retired on 2026-12-18 after every workload moved to the platform, internal and external clusters (`docs/platform-cutover.md`, `docs/internal-cutover.md`, `docs/external-cutover.md`). Its Proxmox VMs (210 on andromeda, 220 on sirius) were destroyed.

## Removed from the repo

- `clusters/cluster0/` (apps, bootstrap, `infra/secrets` and its notes). The per-app notes for rustnzb, HolyArrs, Stalwart, BookOrbit and Jellyfin moved to `clusters/internal/AGENTS.md` and `clusters/external/AGENTS.md`. Everything else is in Git history (`git show dc9d407:clusters/cluster0/...`).
- The ArgoCD path: `main.ts`, `packages/argocd/`, `tools/render.ts`, `install-argo`, `Project`, `ignoreDifferences` and the Argo `Delivery` variant.
- The Traefik path: the Traefik routing variant, the forward-auth `Middleware`, `packages/platform/waf.ts` (CrowdSec), `docs/waf.md`, and the `traefik`, `crowdsec`, `kyoo` and `opentelemetryCollector` charts and the kube-vip, qbittorrent, transmission and dispatcharr images in `versions.ts`.
- The platform's links to cluster0: Gatus checks, OIDC `PushSecret`s and store, API egress, UniFi rules, and the authentik overlap naming.
- Pulumi: the cluster0 Cloudflare tunnel and DNS tokens, the `eso-cluster0` IAM user and the foundation SES users, the cluster0 PKI intermediate, and the cluster0 copy of the rustnzb key.

## Not ported

kyoo, dispatcharr, qbittorrent and transmission were scaled to zero and never ported; their code is in Git history. `transmission/openvpn-creds` existed only in the cluster.

## Cleaned up after the teardown

- The `cluster0-secrets` Pulumi stack was destroyed and removed (its AWS secrets have a 30-day recovery window). Every supplied credential and the shared restic password were verified identical on the other clusters first.
- NAS: 77 scratch zvols deleted with their iSCSI extents and targets: 53 Released VolSync copies on the platform, internal and external clusters, and 24 of cluster0's caches and metrics volumes (VolSync caches, CrowdSec, VictoriaMetrics, zot, Immich ML and Valkey, Jellyfin cache). Three stray iSCSI targets were removed, and the matching Released PV objects deleted.
- DNS: no cluster0 records or owner IDs remained in Cloudflare or UniFi. One orphan TXT ownership record (`a-zz-dns-test`) was deleted.
- The platform Secret `authentik/push-cluster0-token` was deleted, and ten stale authentik applications, providers and groups (kyoo, qbittorrent, torrent, sabnzbd, rustnzb, radarr, sonarr, lidarr, prowlarr, reader).

## Left to do by hand

- cluster0's data zvols and the restic root `backups/volsync` are still on the NAS on purpose: typetype's four volumes (the only copy of its data), kyoo, dispatcharr and qbittorrent (never ported), authentik and gatus databases, and the pre-cutover copies of every moved app. Delete them once you are sure the new clusters' backups are good (the internal holyarrs backup was failing with OOM).
- Four SendGrid DNS records in Cloudflare (`em5750`, `url7118`, `s1`/`s2._domainkey`) that nothing in this repo creates.

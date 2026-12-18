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
- NAS, second pass (2026-12-18 afternoon): the pre-cutover copies of the moved apps and the authentik and gatus databases were deleted (12 zvols: authentik pg, gatus pg, holyarrs-config, home-assistant, immich pg, jellyfin, linkwarden pg, bookorbit data and pg, shakedown pg, stalwart, trilium), plus the Released VolSync copy of holyarrs-config. Each had a `Successful` ReplicationSource on its new cluster within 24 h, no active iSCSI session and no clones. The authentik copy was deleted only after a fresh backup of the platform's database was restored into a scratch volume and Postgres started on it with the same row counts as the live database (241 tables, 5 users, 13 applications, 809 migrations). The NAS went from 62 to 49 zvols.
- VolSync's temporary snapshot copies now use the `truenas-iscsi-scratch` class (`Delete`), so a scheduled backup no longer leaves a Released PV; see Backups in `AGENTS.md`.
- The `lab53` kubeconfig context, cluster and user were removed. Proxmox shows no VM 210 or 220 and no leftover disks, and UniFi has no reservation, fixed IP, rule or DNS record for the cluster0 addresses (only two unnamed historical client entries).

- NAS, third pass (2026-12-18 evening): typetype, kyoo, dispatcharr and qbittorrent were dropped by decision, so their 10 zvols and the typetype and kyoo restic repositories under `backups/volsync` were deleted, and typetype was removed from Git (app, images, network entry, Renovate group), from authentik (application, provider and group) and from the external cluster (namespace). The old linkwarden-data (empty, 2 MiB of data), rustnzb-state (no backup wanted) and navidrome-data zvols were deleted. Navidrome's old volume held real state (`navidrome.db`, artwork, cache; 2,291 files), which the new volume did not have: it was copied across (every file and the database verified by checksum) and backed up (snapshot with 2,291 files) before the old zvol was deleted. linkwarden and navidrome now have `backup: true`; navidrome also needed `backups: true` in its network policy, and an empty volume had made the first "successful" backups meaningless. The NAS now has 38 zvols, exactly the live PVs, with no orphans.

## Left to do by hand

- The restic root `backups/volsync` (and its Backblaze B2 copy) still holds the pre-cutover repositories of the other apps (arr, authentik, bookorbit, gatus, holyarrs, home-assistant, immich, jellyfin, linkwarden, shakedown, stalwart, trilium). They are redundant with `backups/volsync-<cluster>`, and can go once you no longer want the old copies; it is unknown whether the B2 sync mirrors deletions.
- The five SendGrid CNAMEs in Cloudflare (`em5750`, `url7118`, `50331255`, `s1`/`s2._domainkey`) are SendGrid's domain authentication for TrueNAS's outgoing mail (`infra/truenas` sends through `smtp.sendgrid.net`). They are created by hand, not by Pulumi, and must stay while TrueNAS uses SendGrid.
- VM 107 (`external-control-planes-27fd6p`) is still on cassiopeia: an offline migration to sirius is refused because cassiopeia runs Proxmox 9.3.1 and sirius 9.2.3 ("keeping the guest identity requires 9.2.33 or newer"). The external cluster also cannot run on two nodes (the other two 4 GiB nodes have no memory for the evicted pods), so any move of a node means an outage of its stateful apps.

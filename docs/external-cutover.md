# External cluster cutover log

Moves the public apps and the public edge from cluster0 to the `external` cluster. Times are UTC, 2026-12-17 to 2026-12-18. TESTED means exercised on the live clusters; DOCS-ONLY means taken from documentation. The build is in `docs/external-cluster-runbook.md`; the cluster's own notes are `clusters/external/AGENTS.md`.

## Decisions

- Scope: every `externallyAccessible` app on cluster0: radicale, shakedown (`jam`), trilium, linkwarden, jellyfin, bookorbit, immich, plus navidrome (`music`), forscore and typetype, which run at 0 replicas on the new cluster as they did before.
- Shape: three control-plane nodes (2 vCPU, 4 GiB, 32 GiB, machine class `external`, a class of its own so the internal and external clusters scale independently).
- Public edge: cluster-local Tunnel (`external`), Cilium Gateways `internal` (LAN, `10.53.50.50`) and `external` (cloudflared only, `10.53.50.51`). Cloudflare's WAF is the only filter; CrowdSec is not ported.
- DNS only through external-dns: `external-dns-ext` (Cloudflare) and `external-dns-int` (UniFi webhook, so the LAN reaches the public names directly). No DNS in Pulumi.
- State: Postgres and application volumes restored from cluster0's restic repositories after a final backup of the stopped app; radicale, Immich's library and Jellyfin's media are on the NAS; Immich's ML cache, Jellyfin's cache and navidrome's volume start empty; secrets generated in the cluster were regenerated (radicale's password, session and JWT secrets), except the values bound to restored data, which moved to Pulumi.
- Soak: the cluster0 copies stay (scaled to 0, route removed) as the rollback; removing them from Git is a later pass.

## Done

### Preparation

- Code: `site.ts` (VLAN 50: API VIP `.10`, Gateways `.50` and `.51`), `clusters/external/`, a `requestTimeout` option for Cilium routes, `disableSchemaValidation` for Flux Helm releases, the platform's Gatus monitoring `external` and its ESO's egress to the new API.
- Pulumi (each previewed first; each preview held only the intended resources): the `external` tunnel and two DNS tokens (`lab-cloudflare`), the `external-csi` TrueNAS key, the `external` intermediate CA, the IRSA role, OIDC provider and discovery document (and the JWKS after the cluster existed), 22 Secrets Manager values (`external-cluster-secrets` stack) and eight UniFi rules.
- PVE: Omni placed one VM on sirius, which was already swapping with TrueNAS on it; the VM was migrated to cassiopeia by hand before it used its memory (live migration is refused because of the two CD-ROM images; stop, detach, copy the user-data ISO, migrate, re-attach).

### Cluster bring-up (TESTED)

- Machine class and template sync at 20:13. The cluster was Ready 13 minutes later. Both Gateways stayed `Programmed: Unknown` until the Cilium operator was restarted. The first Flux apply of the apps waited on cert-manager for about 15 minutes because Let's Encrypt's production directory answered 503.
- The platform pushes the OIDC client secrets (`push-external`); it needed an egress rule to the new API first.
- Edge, with a temporary forward-auth app and an echo app (removed afterwards): the Tunnel connected (2 pods, HTTP/2), `https://<host>/` through Cloudflare reached the app, forward auth redirected to `auth.lab53.net`, a skipped path reached the backend with the identity headers stripped, and the LAN name returned the client's address in `X-Forwarded-For`. Through the Tunnel the request carries `Cf-Connecting-Ip: <visitor>` and `X-Forwarded-For: <visitor>,<cloudflared pod>`. Through the Tunnel every backend returned `403 Access denied` until cloudflared had an egress rule to the backend and the backend an ingress rule from cloudflared.
- Timeouts (LAN name): a response idle for 330 s fails with `504` at 300 s; 70 s passed. A 300 MB POST at 3 MB/s (97 s) returned `201` through the Immich API (a temporary API key and the uploaded file were deleted afterwards).
- Isolation (from a pod in an exempt namespace, so only UniFi decides): reached the platform Gateway `10.53.30.50:443`, the internal Gateway `10.53.40.50:443`, the NAS `192.168.53.120:443`, Omni's Gateway `:443`, the internet on 443 and the UniFi gateway `192.168.1.1:443` (UniFi lets every zone reach its gateway; `external-dns-int` needs it). Blocked: Proxmox (`10.53.10.21:8006` and the LAN-side address), the admin workstation, other LAN hosts, Omni's API, the platform's API and external Gateway, the internal cluster's API, cluster0's Gateway and API, the NAS on 22, the internet on 80 and 8080. Results: `isolation.txt` of the run, summarized above.
- Pull through zot, a PVC through truenas-csi (all volumes), ESO through IRSA, the Gatus checks (51 endpoints, all passing) and the first scheduled VolSync backups were observed.

### Cutover

| App                           | Moved (route removed) | How                                                                                | Notes                                                                                                                                                                                                                            |
| ----------------------------- | --------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| radicale                      | 21:23                 | NFS only; cluster0 scaled to 0, route removed                                      | the collections listed identically on both clusters before the move; the password is regenerated (`radicale-users` on the new cluster)                                                                                           |
| shakedown                     | 21:43                 | final backup of the stopped Postgres, volume wiped, restored, started              | first restore ran while Flux re-applied the app (below); the second was clean (`shut down at 21:33:12`); 9 users, 58 songs, 68 recordings; OIDC redirect to `auth.lab53.net`                                                     |
| trilium                       | 21:51                 | same                                                                               | 166 notes; the first attempt hit the same race                                                                                                                                                                                   |
| linkwarden                    | 21:57                 | same; the 20 GiB data volume held 68 KB and no files, so nothing else was copied   | 1 user, 24 links, 5 collections                                                                                                                                                                                                  |
| jellyfin                      | 23:01                 | final backup of the config volume (17 minutes), restore (4 minutes)                | 4 users, three libraries; the Jellarr API key from the restored database works and the CronJob applied with 0 changes; SSO redirect works; Argo restarted cluster0's copy during the first backup, so the backup was taken again |
| bookorbit                     | 23:27                 | final backups of the data volume and Postgres, restored                            | astrolabe signs in and reports 0 drift once its admin password and the book-request key came from AWS; 265 book metadata rows                                                                                                    |
| immich                        | 23:50                 | final backup of Postgres, restored, server and ML started from Git afterwards      | 14,387 assets; the library mount check passes; a 300 MB upload over the LAN name succeeded                                                                                                                                       |
| navidrome, forscore, typetype | 23:58                 | routes removed (navidrome, forscore); typetype's Application removed from cluster0 | cluster0's PVs of typetype (4) and navidrome were set to `Retain` first; both public names answer 503 or the login redirect                                                                                                      |

All ten hostnames resolve to `10.53.50.50` on the LAN and through Cloudflare reach the new Tunnel. cluster0's Traefik served the `.int` names (Argo CD, Proxmox, TrueNAS, UniFi, dispatcharr, kyoo, qbittorrent, transmission) until they moved or were removed (`docs/platform-cutover.md`, appliance proxies); its `cloudflared` and `external-dns-ext` still run.

### Problems found and fixed

- **Restores raced Flux.** Suspending the app's Kustomization is not enough: the root `flux-system` Kustomization re-applies every child on its ten-minute interval and resets `suspend`. A reconcile in flight when the app was stopped also re-applied replicas. The helper now suspends both, waits, and checks twice that no pod exists.
- **Argo restarted stopped apps.** Any new git revision makes Argo sync an app whose live replicas differ from Git, even with `selfHeal: false`, and disabling one Application's `automated` policy is undone by the root Application. For bookorbit and Immich the application controller was paused for the whole stop, backup and restore window.
- **ESO reverts patched Secrets.** A generated Secret edited by hand was overwritten at the next reconcile. The values that must match restored data moved to Pulumi.
- **A failed `Job` pod counted as a running workload** in the helper's check and made it exit silently; the helper now counts only pods that are not `Succeeded` or `Failed`.
- **Cilium L7 policy** blocked every backend request through the Tunnel until both sides of the path allowed cloudflared (section Cluster bring-up).
- cluster0's API VIP flapped for about two minutes when sirius (load 9, swapping) was busy while Argo resynced every app after the controller restarted; nothing public depended on it.
- Removing an app from Git leaves its authentik Application, Provider and Group on the platform; the temporary `edgetest` objects were deleted by hand.

### Not tested

- A browser login through authentik for any app, and the mobile or desktop clients (Immich, Jellyfin, bookorbit, Linkwarden). The OIDC redirects, the secrets pushed from the platform and each app's own health endpoint are in place.
- A rebuild and restore of this cluster's etcd (DOCS-ONLY, as on the other clusters), and a restore from this cluster's own restic repository (the first scheduled backups ran and are `Successful`).
- The large upload through Cloudflare: the Free plan caps proxied bodies at 100 MB, so only the LAN name was tested.

## Pending

- Soak, then remove the cluster0 copies from Git: radicale, shakedown, trilium, linkwarden, jellyfin, bookorbit, immich, navidrome and forscore (their stateful volumes are in `Delete` classes on cluster0 except the six set to `Retain`: set the others to `Retain` first), and delete the authentik objects of each if they linger.
- Retire cluster0's `cloudflared`, `external-dns-ext` and `crowdsec` once the soak is over; cluster0's Traefik no longer serves any hostname.
- VolSync's temporary copy PVCs use the `Retain` class, so every scheduled backup on this cluster leaves another released volume on the NAS (also true on the other clusters; the fix is tracked in `~/downloads/teardown-checklist.md`, section 12).
- Move VM 107 back to sirius when it has memory (see the runbook), and shrink cluster0's nodes (it now holds about 3 GiB per node).
- The UniFi API key lives on this internet-facing cluster (`external-dns-int`); it is the same key the other clusters use, and UniFi lets every zone reach its gateway on 443.

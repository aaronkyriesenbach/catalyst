# Internal cluster cutover log

Moves the private workloads from cluster0 to the `internal` cluster. Times are UTC, 2026-12-16 to 2026-12-17 unless stated. TESTED means exercised on the live clusters; DOCS-ONLY means taken from documentation. The build is in `docs/internal-cluster-runbook.md`; the cluster's own notes are `clusters/internal/AGENTS.md`.

## Decisions

- Scope: calino, iso-archive, stalwart, rustnzb, holyarrs, home-assistant and the plumbing (cert-manager, trust-manager, external-secrets, external-dns, reloader, limit-ranges, truenas-csi, snapshot-controller, volsync, restic-server). qbittorrent and transmission were scaled to 0 on cluster0 and not ported.
- Shape: three control-plane nodes (2 vCPU, 4 GiB) so the cluster is highly available from the start; cluster0's two nodes were reduced from 12 GiB to 8 GiB (`node1`) and 7 GiB (`node2`) to make room on andromeda and sirius.
- State: holyarrs, home-assistant and stalwart restored from cluster0's restic repositories (stalwart's 91 MB RocksDB volume holds real calendar data, so it was restored too, beyond the two apps first named); rustnzb, calino and iso-archive start empty.
- rustnzb: one instance, on the internal cluster; BookOrbit (cluster0 now, the external cluster later) calls its `/api` through the internal Gateway with a Pulumi-owned key. The external zone reaches `10.53.40.50:443` only; nothing initiates from the internal cluster towards it.

## Done

### Preparation

- Code: `clusters/internal/`, `site.ts` allocations (VLAN 40: API VIP `.10`, Gateway VIP `.50`), shared factories for the Gateways and the network-policy apps, `packages/platform/network-peers.ts`, an authentik change that lets the same app name be declared on two clusters while it migrates, a `mirrorImages` option and an optional external instance in the external-dns factory.
- Pulumi (each previewed first; each preview held only the intended resources): the `internal-csi` TrueNAS key, the `internal-cert-manager` Cloudflare token, the `internal` intermediate CA, the IRSA role and OIDC provider, 24 Secrets Manager values (`internal-secrets` stack, including the rustnzb key under the `internal`, `cluster0` and `external` prefixes) and the UniFi rules (`docs/network.md`).
- cluster0 memory: `node2` 12 to 8 GiB at 23:05 and later to 7 GiB, `node1` to 8 GiB (the k3s API was down about three minutes each time because both nodes are etcd members). After the first restart `crowdsec-appsec` stayed in `Unknown` for hours (the WAF fails open); the stuck pod was force-deleted and it recovered.

### Cluster bring-up (TESTED)

- Machine class and template sync at 23:10 (machines in about two minutes). The nodes then waited seven minutes for time sync: Talos's default `time.cloudflare.com` uses NTS key exchange on TCP 4460, which the zone's port-restricted internet policy blocked. Etcd and kubelet wait for time. The rule now exists for every managed zone (the platform's nodes had booted before the restriction, so it never showed there).
- Flux bring-up had three ordering problems, all fixed in Git: the cluster-wide default-deny landed before any app's allow policy (the charts could not reach the API server), the DNS allow must precede every app's policy (an app with an egress rule is default-deny for egress even without the global rule), and cert-manager needs TCP and UDP 53 to the internet for the DNS-01 self-check (the platform has the same gap and got the same fix). ESO also cached an invalid store validation until it was annotated.
- Verified: three nodes Ready; the `internal` Gateway Programmed at `10.53.40.50` with a Let's Encrypt wildcard; Flux synced; `aws-secrets-manager` Valid (IRSA); image pulls through the platform's zot (110 `ghcr` requests in zot's log); a throwaway 1 GiB PVC on a temporary `Delete` class mounted, written and read, then deleted with the class; forward auth round trip for calino (`302` to `auth.lab53.net`, outpost path `302`); the platform's Gatus checks the cluster (48 of 48 checks passing after the moves).

### Cutover

| App            | Moved | How                                                                                                     | Notes                                                                                                                                                                              |
| -------------- | ----- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| home-assistant | 00:44 | already at 0 on cluster0; restored from restic, route removed                                           | the restored `.storage/http` and `configuration.yaml` trusted only cluster0's pod CIDR; the first requests through the Gateway returned 400 until `10.62.0.0/16` was added to both |
| calino         | same  | stateless; route removed                                                                                | `public-roots-bundle` in the namespace validates `auth.lab53.net`                                                                                                                  |
| iso-archive    | same  | cluster0's CronJob suspended                                                                            | a test Job downloaded over 443 and was deleted                                                                                                                                     |
| stalwart       | 01:18 | cluster0 stopped, final backup (about 10 minutes), volume wiped, restored, started                      | 84 MB restored; the plan CronJob applied                                                                                                                                           |
| rustnzb        | 00:53 | cluster0 stopped, new instance, same media NFS                                                          | the new instance removed an orphaned incomplete download left by the old one; BookOrbit's astrolabe applied the new URL and key (0 drift)                                          |
| holyarrs       | 02:14 | cluster0 stopped, final backup (about 50 minutes), volume wiped, restored (15 GiB, 11 minutes), started | OIDC secret arrived after the pusher token was created on the platform                                                                                                             |

DNS moved by itself each time: cluster0's external-dns removed its record when the route went and the internal cluster's `external-dns-int` (owner id `external-dns-int-internal-webhook`) created `10.53.40.50` within about two minutes. All five names resolve to `10.53.40.50` on the UniFi gateway; a workstation's resolver cached the empty answer for a while, so test with `--resolve` first. The platform's Gatus was restarted after the first move.

### Not tested

- A browser login for holyarrs and stalwart (the routes, the redirect to `auth.lab53.net` and the OIDC client secrets are in place; the secret pushed by the platform reached `oidc-secrets/oidc-holyarrs`).
- BookOrbit actually queueing a download through the internal rustnzb (its client configuration is in sync and rustnzb answers `/api`; no request was observed in rustnzb's log).
- A rebuild and restore of this cluster's etcd (DOCS-ONLY, as on the platform).

## Pending

- Soak (24 h from the last move): watch Gatus and the apps' logs, then verify one scheduled VolSync run on the internal cluster for every volume, set cluster0's PVs of the six apps to `Retain` and remove their Argo apps from Git (cluster0's class is `Delete`). Until then the cluster0 copies are the rollback.
- Rollback for any app: revert its cluster0 commit (Argo restores the route and replicas), scale the internal copy to 0 and let cluster0's external-dns recreate the record.
- Delete by hand on the NAS: every `Released` PV on the internal cluster (12 after the first day: the VolSync `*-backup-src` copies, the restore caches and the two deleted `volsync-src-*-backup-cache` volumes; list them with `kubectl get pv | rg Released`). VolSync's temporary copy PVCs use the `Retain` class, so each scheduled backup leaves another one (the platform has 14 already); the fix is a separate `Delete` class for those copies, tracked in `~/downloads/teardown-checklist.md` section 12.
- The internal cluster's VMs and cluster0's node sizes: sirius has about 2 GiB free; shrink cluster0's nodes again after the last public app leaves.

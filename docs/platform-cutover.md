# Platform cutover log

Moves the shared services from cluster0 to the platform cluster, one at a time. Times are UTC, 2026-12-15 unless stated. Each entry names what moved, how it was verified, and the rollback. TESTED means exercised on the live clusters; DOCS-ONLY means taken from documentation.

## Done so far

### external-dns on the platform

- PR #380 moved the external-dns app into a shared factory (`packages/shared-apps/external-dns.ts`); cluster0's render was byte-identical.
- PR #382 and the fixes #384 and #385 run two instances on the platform, one per Gateway (`internal` with the UniFi webhook, `external` with Cloudflare proxied), with owner ids `external-dns-int-platform-webhook` and `external-dns-ext-platform-cloudflare`. The UniFi API key is `lab53/platform/external-dns/unifi-api-key` (Pulumi, copied from cluster0's Secret without printing it).
- Findings:
  - **The UniFi webhook ignores `--dry-run`** (TESTED). On its first start it created the two wildcard A records `*.lab53.net` and `*.int.lab53.net` for the platform's wildcard outpost routes. They were deleted by hand within about two minutes (the saved records are in the working notes) and the instance was scaled to zero until the fix. UniFi accepts wildcard A records but rejects the wildcard TXT ownership record, which is why the batch failed.
  - **`external-dns.alpha.kubernetes.io/controller: none` on a route is ignored by the Gateway route source** (TESTED with an `inmemory` provider pod). The fix is `regex-domain-exclusion` for wildcard hosts (`skipWildcardHosts`).
  - **The target annotation key is `external-dns.kubernetes.io/target`**, not the `alpha` one. With the wrong key the Cloudflare instance used the Gateway's private address and Cloudflare refused the proxied record.
- Verified (TESTED): a throwaway route on both Gateways produced the UniFi A and TXT records and the Cloudflare proxied CNAME to the platform tunnel; `curl` returned 200 through the tunnel and through `10.53.30.50`; deleting the route removed all four records. No cluster0 record was touched (owner ids differ, so each cluster skips the other's records).
- Rollback: scale or remove the platform instances; cluster0's DNS is unaffected.

### Firewall

- The platform already reaches the UniFi gateway `192.168.1.1` on 443 and 53 (UniFi allows a custom zone to the built-in Gateway zone by default; TESTED), so no rule was needed for external-dns. The prompt's statement that this was closed was wrong.
- PR #386 added `platform-to-cluster0-gateway` (platform to cluster0's Traefik VIP `192.168.53.201`, TCP 443) for Gatus. `pulumi preview` showed one create; TESTED from a platform pod that the VIP answers and other LAN addresses and PVE stay blocked.

### Gatus

- PR #387: the platform's Gatus checks cluster0's apps at route level (groups Routes and Public), deduplicated against its own checks. Alerts are still off. After the change 45 of 46 checks were green; the one failure is `Routes / Grafana`, because `grafana.int.lab53.net` still resolved to cluster0.

### Observability

- cluster0's Grafana volume was inspected read-only through a temporary pod: no dashboards, no alert rules, provisioned datasources only, users `admin` and the OIDC account. Nothing to preserve; the temporary pod and the local copy of the database were deleted.
- All five `monitoring` PVs on cluster0 were set to `Retain` before the apps were removed (see the cleanup list).

### Observability: cluster0's apps removed, Grafana moved (PR #388)

- The merge pruned cluster0's `victoria-metrics` Application. Its `VMSingle` resource hung in deletion because the operator was removed first and its finalizer could not run; the finalizer was cleared by hand and the Application finished deleting. Expect this whenever the app is removed again.
- The authentik blueprint on cluster0 lost the Grafana client; only the worker pod rolled and `auth.lab53.net` stayed ready throughout.
- `grafana.int.lab53.net` moved by itself: cluster0's external-dns removed its record when the route went, the platform's created `10.53.30.50` (owner `external-dns-int-platform-webhook`), and the page answers 200. Grafana signs in with its local admin account until authentik moves; the OIDC button does not work yet.
- Gatus held a keep-alive connection to the old address for several minutes and reported 404; restarting the pod cleared it. After that all 46 checks were green.

### status.lab53.net moved to the platform (PRs #389, #390, #391, #392)

- Cluster0's Gatus lost its HTTPRoute, so cluster0's external-dns deleted the A record and the Cloudflare CNAME and the platform's created them (UniFi A `10.53.30.50`, CNAME to the platform tunnel `0b9d52e7-…`) within about two minutes. The platform's Gatus alerts were turned on in the same PR once 46 of 46 checks were green. Gatus history on the platform started fresh; cluster0's Gatus keeps its own database.
- **Public outage of about 25 minutes (17:25 to 17:48).** The platform tunnel had never carried traffic (the earlier "public" test resolved through the UniFi record, so it used the LAN path). Through the tunnel Cloudflare returned `403 Access denied`. Cause (TESTED, reproduced from a pod with cloudflared's labels and watched in Hubble): Cilium polices a request through a Gateway as client pod to backend pod, so cloudflared needs egress to the backend pods and each backend needs ingress from cloudflared. `entities: ingress`, `world` and CIDR egress made no difference. #390 added the wrong rule (the `ingress` entity); #391 declared both sides for Gatus (8080) and authentik (9000). Temporary hand-applied policies used for the diagnosis were deleted. The authentik side was verified with a cloudflared-labelled pod (200).
- Nothing alerted during the outage: the route conditions accept any status below 500 except 404, so a 403 passes. Marking cluster0's Gatus exempt also removed the only Routes and Public checks of `status.lab53.net`, restored by `selfRouteChecks` (#392).
- Rollback (not used): revert #389, then delete the platform-owned `status` records (UniFi A and TXT, Cloudflare CNAME and TXT) with the platform's external-dns scaled to zero, so cluster0's recreates them.

### external-cert-deployer moved to the platform (PRs #393 to #395 and the unsuspend PR)

- Preparation: UniFi rule `platform-to-pve-api` (Pulumi, TESTED), three deploy credentials copied from cluster0's Pulumi config into the platform stack without printing them, leaf certificates issued by the platform intermediate (the same root as cluster0's, identical `ca.crt` hash), the app staged with its CronJobs suspended.
- TLS: the platform's script verifies the appliance's current chain against the internal root before sending credentials or keys. TESTED from a pod in the deployer's namespace (nothing pushed): UniFi, TrueNAS, `andromeda` and `sirius` verified; `cassiopeia` was refused because it serves Proxmox's own self-signed certificate (cluster0's deployer never served it; its list of `192.168.53.101` and `.102` are `andromeda` and `sirius`). The Proxmox job therefore covers those two nodes. Bootstrapping `cassiopeia` needs a one-time manual certificate upload.
- Cutover (18:00 to 18:20): cluster0's three CronJobs were suspended by hand (none active), then removed from git with the Gatus heartbeats and secret reader. First platform runs, manual and one at a time: UniFi, Proxmox, TrueNAS. Each appliance now serves the platform-issued leaf (Proxmox: five addresses of two nodes), `ui.int`, `pve.int` and `truenas.int` through cluster0's Traefik still answer, all three heartbeats are green and 49 of 49 checks pass. The TrueNAS restart caused no visible storage errors.
- Rollback (not needed): suspend the platform CronJobs, revert #395 and resume cluster0's.

### Gatus and Apprise: cluster0's copies removed (PR #397)

- Removed once the status page, the cert-deploy heartbeats and Alertmanager had all moved. The two `gatus` PVs on cluster0 were set to `Retain` first; Gatus history on the platform starts fresh (decision: not worth restoring; the old database is retained on the NAS and in its restic repository).
- TESTED on the platform: Alertmanager to Apprise to SES (a labelled test alert was delivered by email) and Gatus to Apprise (a real alert and its resolution, see below).

### zot.int.lab53.net moved to the platform (PRs #398 and #399)

- Warm-up: requesting every `repo:tag` through the platform zot pulled from Docker Hub, which answered 429 (anonymous limit), leaving child manifests missing. Instead the platform zot got cluster0's zot as a temporary first sync peer (a `syncPeers` option plus egress to the cluster0 VIP on 443, both removed in #399) and every linux/amd64 manifest of the 77 refs cluster0 runs was requested. Verified (TESTED): 783 blobs checked by `HEAD`, none missing.
- Cutover: cluster0's zot lost its HTTPRoute; cluster0's external-dns deleted `zot.int.lab53.net` and the platform's created `10.53.30.50` (about three minutes in total). A fresh pod with `imagePullPolicy: Always` on each of cluster0's two nodes pulled `docker/library/busybox:1.37` through the platform zot. Anonymous uploads and deletes on the platform zot return 401, reads return 200 (TESTED).
- cluster0's zot still runs, without a route, as the rollback target. Rollback: revert #399 and delete the platform-owned `zot.int` records (platform external-dns scaled to zero) so cluster0's recreates them.
- Not exercised: `bun run verify-zot-access`'s pull-through of all five prefixes (it would hit Docker Hub while it is rate limiting). A cold pull of an image that is not cached still depends on Docker Hub's anonymous limit.

### authentik moved to the platform (2026-12-16)

- Preparation: the OIDC client secrets are generated on the platform and pushed to cluster0 by ESO (PRs on master `a62029c`, `49859ec`, `7c90be4`), the Pulumi rule `platform-to-cluster0-api-6443` (UniFi) and an ESO egress rule on the platform. Rehearsed (TESTED, details in `docs/authentik-cutover-runbook.md`): the push into a throwaway namespace on cluster0, a scratch restore with a real password login, and Traefik to the platform Gateway through a selector-less Service.
- Window (03:33 to 03:37 UTC): cluster0's authentik scaled to zero, the platform's database dropped and recreated from a streamed `pg_dump` (62 s), all 241 tables with identical row counts and identical content hashes for users, groups, applications, OAuth2 providers, password devices, tokens and flows. The platform's authentik was Ready 75 s after scale-up. Then the cutover commit: cluster0's route removed, the Middleware address and per-app outpost rule pointed at the platform, the seven OIDC clients' secrets regenerated and pushed.
- Verified (TESTED, by queries; nobody logged in): each of the six deployed OIDC apps' own `<app>-oidc-credentials` is accepted by the platform's token endpoint (`invalid_grant` for a bogus code, `invalid_client` with a wrong secret), as is Grafana's on the platform; authentik's stored secrets, the platform Secrets, the pushed Secrets and the apps' Secrets all hash the same; authorize requests for jellyfin, shakedown and stalwart (public) reach the login flow; calino, etree and forscore return the login redirect through cluster0's Traefik; `auth.lab53.net` resolves to `10.53.30.50` in UniFi and to the platform tunnel in Cloudflare; all 46 Gatus checks pass.
- Surprises: a Traefik replica on cluster0 kept returning `404` for the protected hosts after the config change (about half the requests, none reaching authentik) until its pod was deleted; restart both after changing the forward-auth Middleware. The `catalyst` Application needed a hard refresh before Argo created `oidc-secrets`. `EndpointSlice`s need `conditions.ready: true` for Traefik. The authentik chart's `server`/`worker` need `replicas: 0` in values to stay scaled down across syncs.
- Rollback (not used): revert the cutover commit, scale cluster0's authentik back up, and let cluster0's external-dns recreate the records (details in the runbook). cluster0's database is untouched.

### Appliance proxies moved to the platform (2026-12-18)

- Code: the `appliance-proxies` app (`clusters/platform/apps/appliance-proxies.ts`) and `packages/platform/appliances.ts` (names, backend hostnames and the Proxmox node list, shared with the deployer). `pve.int` now has two endpoints, `10.53.10.21` and `.22` (andromeda and sirius, the nodes that serve the platform leaf), instead of cluster0's `192.168.53.100`, which the platform zone cannot reach. The namespace is a target of the trust-manager `Bundle`.
- Tested before the move (TESTED): every route and `BackendTLSPolicy` Accepted and ResolvedRefs; `curl --resolve <name>.int.lab53.net:443:10.53.30.50` returned the UniFi page (200), the Proxmox page (200 on six requests in a row) and TrueNAS (302 to `/ui/`), so the backend certificate validated against the internal root; a WebSocket upgrade to TrueNAS's `/api/current` returned 101; the exact-host routes took precedence over authentik's `*.int` outpost wildcard; no Cilium egress rule was needed (the Gateway is the `ingress` entity).
- Cutover: the routes, Services, EndpointSlices, `BackendTLSPolicy`s and backend `Certificate`s left cluster0's `traefik` app (`externalApps*.ts` and `tools/sync-external-certs.ts` deleted); cluster0's external-dns removed the three records and the platform's created `10.53.30.50` within about two minutes. Platform Gatus restarted afterwards; all 56 endpoints passed, including the Infrastructure checks that moved with the app (appliances, Proxmox nodes, the NAS's NFS port).
- The last routes on cluster0 went in a second commit: Argo CD (`argocd.int`, reachable now only with `kubectl -n argocd port-forward svc/argocd-server 8080:80`) and the scaled-to-zero dispatcharr, kyoo, qbittorrent and transmission. cluster0's Traefik serves no hostname; `traefik/http-redirect` (a catch-all port 80 redirect) remains.
- `traefik/{proxmox,truenas,unifi}-deploy-creds` in cluster0's Pulumi inventory are unused and still to be removed with the stack.

## Findings and runbook notes

- **Gatus keeps connections to the old address after a DNS move** and reports a false failure for several minutes (Grafana, then Zot). With alerts on, Zot produced a real "failing" and "resolved" email pair. Restart Gatus (`kubectl -n gatus rollout restart deploy/gatus`) right after any DNS move, before the failure threshold.
- **A DNS name moves by removing the route from the cluster that owns it.** The other cluster's external-dns creates the record within one to three minutes. There is no dry-run (the UniFi webhook ignores it), so test with a throwaway route.
- **A public check through a Cloudflare edge address needs `--resolve`**; a plain `curl` from the LAN resolves the UniFi record and tests the LAN path instead.
- **Cilium polices Gateway traffic as client pod to backend pod**: every app reachable through the tunnel needs ingress from cloudflared and cloudflared needs egress to it (see `docs/network.md` section 5).
- **Removing an operator-managed app can hang on a finalizer** (VMSingle). Clear the finalizer on the resource that is already deleting.
- The pre-commit checks flagged the Pulumi-generated config lines (line length): not fixable.

## What each cluster depends on in the other now

- cluster0 depends on the platform for: image pulls (`zot.int.lab53.net`), login (authentik, through `https://auth.lab53.net` for forward auth and OIDC, and the client secrets the platform pushes into `oidc-secrets`), and the status page and alerts that watch it.
- The platform depends on cluster0 for: its API server on 6443 (the OIDC secret pushes) and the names of its own routes that cluster0 serves. Gatus checks cluster0's routes at `192.168.53.201:443`.
- Both depend on the NAS (iSCSI, NFS, API) and on the shared Pulumi-owned AWS secrets.

## Not done (needs the user)

- **cluster0's authentik**: scaled to zero with no route (`replicas: 0` in git) and its database retained, as the rollback. After the soak (two days): back up the platform's database, set the cluster0 PVs to `Retain`, delete `clusters/cluster0/apps/authentik.ts` (`--cascade=false` where resources must survive) and the `k8s-authentik` leftovers, update `docs/authentik.md` again, and delete the platform Secret `authentik/push-cluster0-token` with cluster0.
- **Pending secrets and tokens**: client-secret rotation (90 days) was exercised only for propagation, not for a real expiry. Federated pusher authentication for the Omni-built clusters is built (`clusters/platform/AGENTS.md`): the platform mints one hour tokens that the internal and external API servers trust, so no pusher credential is copied by hand.
- **cluster0's zot**: retire after a soak (the PVC `zot/zot-data` is 50Gi, `Delete` reclaim: set `Retain` first).
- **cassiopeia** (`10.53.10.23`): served Proxmox's own certificate; the first certificate was uploaded by hand on 2026-12-18 and the deployer now covers it.

## Cleanup list (not done: needs a decision to delete)

| Item                                                                                                                                                                | Where                                           | State                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `monitoring/vmsingle-vm` (25Gi), `vlsingle-vm` (20Gi), `vtsingle-vm` (5Gi), `vm-grafana` (2Gi), `queue-otel-gateway-0` (2Gi)                                        | cluster0 zvols                                  | PV `Retain`; `vmsingle-vm` and `vm-grafana` are Released, the others still Bound to PVCs the operator created |
| 27 VictoriaMetrics CRDs and the `monitoring` namespace                                                                                                              | cluster0                                        | left behind by the removed chart                                                                              |
| `gatus/data-gatus-postgres-0` (10Gi), `gatus/volsync-src-data-gatus-postgres-0-backup-cache` (1Gi), restic repository `backups/volsync/gatus/data-gatus-postgres-0` | cluster0 zvols and NAS                          | PV `Retain`; the cache PV is Released, the data PVC is still Bound (the StatefulSet's claim)                  |
| `apprise` namespace secrets `lab53/cluster0/apprise/*`                                                                                                              | AWS Secrets Manager (Pulumi `cluster0-secrets`) | unused by cluster0 now; owned by Pulumi, delete with the inventory entries                                    |
| the three `<app>-backend-cert` Certificates in `apps/traefik/externalApps.ts`                                                                                       | cluster0                                        | removed with the appliance proxies (2026-12-18)                                                               |
| `traefik/{proxmox,truenas,unifi}-deploy-creds` in cluster0's Pulumi inventory and AWS                                                                               | cluster0 secrets project                        | unused by cluster0 now; the platform has its own copies                                                       |
| `cluster0/zot` (app without route) and `zot/zot-data` (50Gi)                                                                                                        | cluster0                                        | rollback target, retire after the soak                                                                        |
| `external-dns-unifi-secret` on cluster0                                                                                                                             | cluster0                                        | still used by cluster0's `external-dns-int`                                                                   |
| `aaronkyriesenbach/kyoo_front` in cluster0's zot                                                                                                                    | cluster0 zot                                    | stray, unprefixed repository (kyoo's front is scaled to 0), not copied                                        |

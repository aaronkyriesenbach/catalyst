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

## Open: zot warm-up

The platform zot was warmed by requesting every `repo:tag` cluster0 runs through it (on-demand pull-through). Docker Hub answered 429 (anonymous rate limit), so the index manifests are cached but some `linux/amd64` child manifests are not (checked: postgres 16 and 17, restic rest-server, trilium). Re-run only after the limit window has passed, and request the missing digests only. Do not move `zot.int.lab53.net` before every image cluster0 runs is cached.

## Cleanup list (not done: needs a decision to delete)

| Item                                                                                                                         | Where          | State                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------- |
| `monitoring/vmsingle-vm` (25Gi), `vlsingle-vm` (20Gi), `vtsingle-vm` (5Gi), `vm-grafana` (2Gi), `queue-otel-gateway-0` (2Gi) | cluster0 zvols | PV `Retain`; `vmsingle-vm` and `vm-grafana` are Released, the others still Bound to PVCs the operator created |
| 27 VictoriaMetrics CRDs                                                                                                      | cluster0       | left behind by the removed chart (the Application did not delete them)                                        |

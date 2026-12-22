# Internal cluster: build, rebuild and restore

Everything specific to `clusters/internal` that `packages/omni/README.md` does not cover, in the order a rebuild needs it. The cutover log is `docs/internal-cutover.md`.

## Prerequisites on other stacks (Pulumi, in this order)

1. `infra/truenas`: the `internal-csi` API key (output `internalCsiApiKeyValue`).
2. `infra/cloudflare`: the `internal-cert-manager` token (output `internalCertManagerApiToken`). The cluster has no tunnel and no `external-dns-ext`.
3. `infra/pki`: `internal` has a `pki-internal` mount in OpenBao (P5.1); the Pulumi-issued intermediate `lab53/internal/cert-manager/internal-ca` is retired (P5.4, deleted in P7.3) and nothing reads it.
4. `infra/aws/foundation`: `internal` is in `site.irsa.clusters` (role `internal-eso`, OIDC provider, discovery document). The JWKS is added after the cluster exists (below).
5. `clusters/internal/infra/secrets`: Secrets Manager values under `lab53/internal/` (see its README).
6. `infra/unifi`: the zone rules for VLAN 40 (`docs/network.md`); the machines need TCP 4460 (NTS) as well as 443 to the internet or they never finish booting.

Copying supplied values between stacks without printing them: `(cd <source stack dir> && pulumi config get -s prod <key>) | pulumi config set --secret <key>`. `pulumi config get` prints nothing and exits non-zero when the stack is not selected, so always pass `-s prod`.

## Bring-up

1. `bun run omni-template internal /tmp/internal-omni`, then `omnictl apply -f machine-class.yaml`, `omnictl cluster template validate|diff|sync -f omni-cluster.yaml`. Machines are created in about two minutes; the nodes need about seven more to finish booting and the Kubernetes API and Flux follow. Read `omnictl machine-logs <machine id>` if a node stays in stage 1.
2. `omnictl kubeconfig <path> -c internal --service-account --user <name> --ttl 24h --merge=false -f`.
3. Publish the JWKS: set `jwks:internal` on `infra/aws/foundation` to `kubectl --kubeconfig <path> get --raw /openid/v1/jwks` and `pulumi up`. Then restart ESO. `ClusterSecretStore/aws-secrets-manager` must become `Valid`.
4. Commit `api-ca.crt` (`kubectl -n kube-system get cm kube-root-ca.crt -o jsonpath='{.data.ca\.crt}'`) so `cluster.ts` sets `oidcSecrets: pushed`.
5. Nothing to copy: the platform's refresher mints `authentik/push-internal-token` itself (`clusters/platform/AGENTS.md`). Within 20 minutes of the cluster being reachable the store turns `Valid` on its own. To skip the wait, run `kubectl --context platform -n authentik create job --from=cronjob/push-token-refresher push-token-refresher-now`. The Omni template already makes this cluster's API server trust the platform issuer (`trustedIssuers` in `omni.ts`); publishing the platform's own JWKS is the only other requirement, and it is already in place.

### Order problems found (all fixed in Git; keep them in mind)

- The default-deny used to apply with the first Kustomization and starved Helm of the API server. It now waits for every plumbing app.
- The DNS allow (`network-policy-dns`) must be live before any app's own allow policy, because an app that has a policy with egress rules is default-deny for egress even without the cluster-wide rule.
- cert-manager needs TCP and UDP 53 to the internet for the DNS-01 self-check.
- ESO caches a failed store validation. After publishing the JWKS, annotate the `ClusterSecretStore` with `force-sync=$(date +%s)` or restart ESO. The `push-<cluster>` stores revalidate every 60 seconds on their own.
- Each new artifact makes the whole Kustomization chain reconcile in order; a `volsync is not ready` message a minute after a push is normal.

## Restoring an app's data from a restic repository

Repositories are `rest:http://restic-server.restic-server:8000/<namespace>/<pvc>` (this cluster) and `backups/volsync/<namespace>/<pvc>` on the NAS (cluster0's).

1. Scale the app to 0 and wipe the volume (a pod that mounts the PVC and runs `find /d -mindepth 1 -delete` as the app's uid).
2. If the repository is another cluster's, deploy a read-only rest-server over `backups/volsync` (the version used for the cutover: `git show b5339cb:clusters/internal/apps/restic-migration.ts`, with `--append-only`; its ExternalSecrets are the `<pvc>-restic-migration` Secrets and the movers need egress to it).
3. Apply a `ReplicationDestination` by hand: `restic.repository` the Secret, `destinationPVC` the PVC, `copyMethod: Direct`, `cacheStorageClassName: truenas-iscsi` (the cache PVC has no default class otherwise), `moverPodLabels: {lab53.net/backup-mover: "true"}` and a `moverSecurityContext` that matches the app's uid, `trigger.manual` set to a new string. Wait for `status.latestMoverStatus.result: Successful`, then delete the object.
4. Start the app. If it sits behind a Gateway of this cluster, make sure its own trusted-proxy settings include `10.62.0.0/16`.

A final backup on the old cluster: scale the app down, then `kubectl patch replicationsource <name> --type merge -p '{"spec":{"trigger":{"schedule":null,"manual":"final-1"}}}'` and wait for `status.lastManualSync`. A 15 GiB volume (holyarrs) takes about 40 minutes to scan.

## Resizing and node memory

The platform and internal VMs are placed round-robin over andromeda, sirius and cassiopeia. Check `pvesh get /cluster/resources --type vm` after any resize and `free -m` on each host: sirius also runs the TrueNAS VM and was close to swapping before cluster0's `node2` was reduced from 12 to 8 GiB.

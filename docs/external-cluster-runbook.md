# External cluster: build, rebuild and restore

Everything specific to `clusters/external` that `packages/omni/README.md` does not cover, in the order a rebuild needs it. The cluster's own notes are `clusters/external/AGENTS.md`; the cutover log is `docs/external-cutover.md`. `docs/internal-cluster-runbook.md` describes the parts that are identical (Pulumi order, JWKS, `api-ca.crt`, restoring from restic).

## Prerequisites on other stacks (Pulumi, in this order)

1. `infra/truenas`: the `external-csi` API key (output `externalCsiApiKeyValue`).
2. `infra/cloudflare`: the tunnel `external` (outputs `externalTunnelId`, `externalTunnelAccountTag`, `externalTunnelCredentialsSecret`) and the tokens `external-cluster-cert-manager` and `external-cluster-external-dns`. `edge.cloudflareTunnelId` in `cluster.ts` must equal `externalTunnelId`.
3. `infra/pki`: `external` has a `pki-external` mount in OpenBao (P5.1); the Pulumi-issued intermediate `lab53/external/cert-manager/internal-ca` is retired (P5.4, deleted in P7.3) and nothing reads it.
4. `infra/aws/foundation`: `external` is in `site.irsa.clusters` (role `external-eso`). The JWKS (`jwks:external`) is added after the cluster exists.
5. `clusters/external/infra/secrets` (project `external-cluster-secrets`): the Secrets Manager values under `lab53/external/`. Supplied values are copied from the other stacks without printing them: `(cd <stack dir> && pulumi config get -s prod <key>) | pulumi config set --secret -s prod <key>`. Values bound to restored data are supplied too: `immich-immich-db` (JSON with `DB_DATABASE_NAME`, `DB_HOSTNAME`, `DB_PASSWORD`, `DB_PORT`, `DB_USERNAME`), `bookorbit-astrolabe-admin` (`{"password": ...}`) and `bookorbit-book-request-key` (`{"key": ...}`). The rustnzb key under `lab53/external/bookorbit/` is written by the internal stack.
6. `infra/unifi`: the zone rules for VLAN 50 (`docs/network.md`): NAS, Omni, internet (443, 587, 7844, 53, 4460, UDP 53 and 123), the platform Gateway, the internal Gateway (rustnzb), the LAN to the external Gateway `10.53.50.50`, the platform to this cluster's API (6443) and Gateway (443).

## Bring-up

1. `bun run omni-template external /tmp/external-omni`, then `omnictl apply -f machine-class.yaml`, `omnictl cluster template validate|diff|sync -f omni-cluster.yaml`.
2. Check where the three VMs landed (`pvesh get /cluster/resources --type vm`). If one is on sirius, move it before it uses its memory: stop it, `qm set <id> --delete ide0,ide2`, copy `user-data-<id>.iso` to the target's `/var/lib/talos-images/template/iso/` (through your workstation: `scp -3`), `qm migrate <id> <node> --with-local-disks`, then on the target `qm set <id> --ide0 talos-images:iso/user-data-<id>.iso,media=cdrom --ide2 local:iso/<hash>.iso,media=cdrom --boot "order=scsi0;ide2;net0;ide0"` and start it. A live migration fails because of the two CD-ROM images.
3. `omnictl kubeconfig <path> -c external --service-account --user <name> --ttl 24h --merge=false -f`.
4. Publish the JWKS: `kubectl --kubeconfig <path> get --raw /openid/v1/jwks`, set it as `jwks:external` on `infra/aws/foundation` and `pulumi up`. Restart ESO. `ClusterSecretStore/aws-secrets-manager` must become `Valid`.
5. Commit `api-ca.crt` (`kubectl -n kube-system get cm kube-root-ca.crt -o jsonpath='{.data.ca\.crt}'`) so `cluster.ts` sets `oidcSecrets: pushed`.
6. Nothing to copy: the platform's refresher mints `authentik/push-external-token` itself (`clusters/platform/AGENTS.md`). The store turns `Valid` within 20 minutes of the API being reachable, or at once after `kubectl --context platform -n authentik create job --from=cronjob/push-token-refresher push-token-refresher-now`. The Omni template already makes this cluster's API server trust the platform issuer (`trustedIssuers` in `omni.ts`).
7. **Restart the Cilium operator** (`kubectl -n kube-system rollout restart deploy/cilium-operator`) if the Gateways stay `Programmed: Unknown` with no address. The Gateway API CRDs arrive in the same Omni sync as Cilium and the controller does not pick them up until it restarts (seen here: both Gateways sat at `Waiting for controller` until the restart).

### Order problems found (all fixed in Git; keep them in mind)

- Let's Encrypt's production directory answered `503` to account registration for about ten minutes after bring-up (staging worked). cert-manager retries by itself; `gateways` and everything behind it waits for the `letsencrypt-prod` issuer.
- The platform's ESO needs egress to this cluster's API (`externalApiEgress`) before the `push-external` store validates.
- A new public app needs the Cilium rules on both sides of the tunnel path: ingress to its pods from `cloudflared`, and cloudflared's egress to its pods (`publicBackends`). The symptom is a `403 Access denied` from the Gateway for requests through the tunnel while the LAN name works. `cilium-dbg monitor -t policy-verdict -t l7` on the node shows `Request http from [reserved:ingress] ... verdict Denied`.
- The `immich` chart needs `disableSchemaValidation` on Flux (Helm 4 rejects the bjw-s schema's remote reference).
- ESO reverts a hand-patched generated Secret as soon as the `ExternalSecret` reconciles. A value that must match restored data (a database password, an encryption key) has to come from AWS.

## Restoring an app's data from cluster0's restic repositories

The repositories are `backups/volsync/<namespace>/<pvc>` on the NAS. A read-only `rest-server` over that directory (`resticServer({ repositoryPath: "backups/volsync" })` with `--append-only`, plus one `buildResticConfigSecret(<ns>, <pvc>, { secretName: "<pvc>-restic-migration", serverUrl: "rest:http://restic-migration.restic-migration:8000", explicitNamespace: true })` per volume and an egress allow from the VolSync mover pods) is deployed for the restore and removed afterwards: `git show 76f38ab:clusters/external/apps/restic-migration.ts`. Per volume:

1. On cluster0, **pause Argo's application controller** (`kubectl --context lab53 -n argocd scale sts/argocd-application-controller --replicas=0`). Argo's auto-sync restarts a stopped app whenever a new revision lands, even with `selfHeal: false`; disabling one Application's `automated` policy does not hold (the root Application resets it on its next sync). Scale the app to 0, then take a final backup: `kubectl patch replicationsource <pvc>-backup --type merge -p '{"spec":{"trigger":{"schedule":null,"manual":"final-1"}}}'` and wait for `status.lastManualSync` (a 10 GiB volume takes 2 to 17 minutes).
2. On the external cluster, **suspend the app's Kustomization and the root `flux-system` Kustomization** (`spec.suspend: true`). The root one re-applies every child every ten minutes and sets `suspend` back to false, which restarted the app in the middle of two restores. Wait until neither is reconciling, scale the app's Deployments and StatefulSets to 0 and check twice, forty seconds apart, that no pod exists. Ignore `Succeeded` and `Failed` pods: a failed CronJob pod (jellarr) otherwise looks like a running workload.
3. Wipe the volume with a root pod that runs `find /d -mindepth 1 -delete` (needs `DAC_OVERRIDE`, `FOWNER` and `CHOWN`; the namespace's `restricted` warning is only a warning).
4. Apply a `ReplicationDestination` by hand (`copyMethod: Direct`, `destinationPVC`, `repository: <pvc>-restic-migration`, `cacheStorageClassName: truenas-iscsi`, `cacheCapacity: 1Gi`, `moverPodLabels: {lab53.net/backup-mover: "true"}`, `moverSecurityContext` with the app's uid and gid, `trigger.manual` set to a new string). Wait for `status.latestMoverStatus.result: Successful`, then delete it. A restore took 3 to 240 seconds.
5. Resume the app's Kustomization and the root one and annotate both with `reconcile.fluxcd.io/requestedAt`. Check the app's own data (row counts, a login) before changing DNS.

Postgres comes back with `database system was shut down at <time>` when the source was stopped before its backup. A restore into a running Postgres produces `unexpected data beyond EOF` and `invalid relfrozenxid` errors: stop the pod, wipe and restore again.

## Moving a hostname between clusters

Remove the route from cluster0 (`webPort: undefined`, `status: { exempt: "Moved to the external cluster" }`, `replicas: 0`) in the same push that Argo syncs; cluster0's external-dns deletes the Cloudflare CNAME and the UniFi A record and this cluster's instances create theirs about one to two minutes later. Until the new records exist the name answers 530 from Cloudflare. Test with `curl --resolve <host>:443:10.53.50.50` (the LAN Gateway) and `--resolve <host>:443:<a Cloudflare address>` (the tunnel) before and after. The workstation's resolver caches the empty answer; ask `192.168.1.1` directly.

## Rebalancing the VMs

The three nodes (2 vCPU, 6 GiB) sit on three hosts: `external-control-planes-bj8tpk` (VM 106) on andromeda, `-6qz5nw` (VM 110) on cassiopeia and `-vk2547` (VM 109) on sirius. The provider's placement put all three replacements on andromeda, so 110 and 109 were moved by hand with the migration steps above (target host, `--with-local-disks`, the `user-data-<id>.iso` copied to the same storage on the target). The provider still records them on andromeda, so deleting their machine requests later leaves the VMs running: stop and `qm destroy <id> --purge` them by hand (`packages/omni/README.md`, Resize machines). Sirius is the tight host: with 109 it has about 4 GiB available beside the NAS VM.

## Rebuild checklist

Everything above in order, then the apps restore themselves from Git; restore the stateful volumes from this cluster's own repository (`backups/volsync-external`, the shared Pulumi-owned password) with the steps above, using `rest:http://restic-server.restic-server:8000/<ns>/<pvc>` as the repository and no migration server. Republish the JWKS; the push token needs nothing.

# P2.7: OpenBao disaster recovery drill 1

Date: 2026-12-21. Cluster: `platform` (kubectl context `platform`). Plan task: P2.7 in `docs/openbao-adoption-plan.md`.

Labels used below: TESTED (ran it, saw the result), READ (read in code or logs), ASSUMED (inferred, not shown).

No secret value appears in this document: every result is PASS/FAIL, a name, a length or a timing.

## Result

The raft snapshot that the `openbao-snapshot` CronJob wrote to the NAS restored into a throwaway OpenBao 2.7.4 on the platform cluster, using the same static unseal key and a fresh `bao operator init`. After the restore every check passed: the KV mount, the canary hash, both auth backends and their roles, all eight policies, both downstream token roles, and the `pulumi` AppRole role-id. The throwaway namespace was deleted and confirmed gone.

| Measure                                                                                                                 | Value                                                                    |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Snapshot restored                                                                                                       | `openbao-20261221T202253Z.snap`, 58905 bytes (TESTED, named in `latest`) |
| `bao operator raft snapshot restore -force` command (client), 2 timed runs                                              | 0.41 s and 0.43 s (the first run was not timed)                          |
| Server accepts restore (log `shutting down prior to restoring snapshot`) to active again (`post-unseal setup complete`) | 5.56 s (20:29:56.590 to 20:30:02.148 UTC, READ in the drill pod log)     |
| Restore start to first `initialized=true sealed=false` seen by a polling `kubectl exec` (run 2)                         | 5.97 s                                                                   |
| Restore start to the AppRole checks finished (run 3, includes a 3 s sleep and one `kubectl exec`)                       | 16.4 s                                                                   |
| Restore start to all checks finished, including break-glass (run 3, includes two failed attempts at decoding)           | 62.5 s (not representative; see gotcha 4)                                |

Restore time for planning: about 6 s from the command to a serving, unsealed instance for a 59 KB snapshot, and about 16 s to a verified state. The 5 s gap between `restored user snapshot` and `running post snapshot restore invalidations` in the log looks like a fixed wait inside OpenBao (ASSUMED, not checked in the source), so it will not grow with a small data set. A larger data set was not tested.

## Setup (TESTED)

Everything lived in namespace `openbao-drill`, created by hand and never by Flux. Nothing in namespace `openbao` was changed: the live pod `openbao-0` has 0 restarts and the same creation time before and after (`2026-12-21T19:26:09Z`), and it was still `initialized=true sealed=false` at the end.

1. Image tag read from the live StatefulSet: `kubectl --context platform -n openbao get sts openbao -o jsonpath='{.spec.template.spec.containers[0].image}'` gave `ghcr.io/openbao/openbao:2.7.4`. The platform runs images from upstream.
2. The NFS export and subPath come from the CronJob spec (`kubectl ... get cronjob openbao-snapshot -o json`): server `192.168.53.120`, path `/mnt/tank/data`, subPath `backups`. The drill pod mounts the same export with `readOnly: true`, so no `kubectl cp` was needed and the restore command reads the snapshot straight from `/backups/openbao-snapshots/`.
3. The unseal key was copied without printing it:

   ```sh
   kubectl --context platform -n openbao get secret openbao-unseal -o json |
     jq '{apiVersion:"v1",kind:"Secret",metadata:{name:"openbao-unseal",namespace:"openbao-drill"},type:.type,data:.data}' |
     kubectl --context platform apply -f -
   ```

   The copy was compared by hash: `sha256` of the base64 `data.key` of both Secrets matched (first 12 hex characters `750e6beb15f9` on both sides; a hash, not the key).

4. Data was an `emptyDir` (`sizeLimit: 1Gi`). No PVC and no StorageClass was used, so nothing can remain on the NAS.
5. No Service, route or Gateway was created. Every command ran with `kubectl exec` against `127.0.0.1` inside the pod. No NetworkPolicy was added and none was needed: `kubectl exec` and the NFS mount worked under the platform's default-deny (the node's kubelet mounts NFS, not the pod; TESTED), and the pod never used the pod network.
6. Server config (the drill differs from the live Helm values in three ways: **TLS is disabled** on both listeners because nothing leaves the pod, the node id is `openbao-drill-0`, and there is no `service_registration`, audit or Kubernetes auth config of its own):

   ```hcl
   ui = false
   disable_mlock = true
   api_addr = "http://127.0.0.1:8200"
   cluster_addr = "http://127.0.0.1:8201"
   listener "tcp" {
     address = "127.0.0.1:8200"
     cluster_address = "127.0.0.1:8201"
     tls_disable = true
   }
   listener "tcp" {
     address = "127.0.0.1:8210"
     cluster_address = "127.0.0.1:8211"
     tls_disable = true
     disable_unauthed_generate_root_endpoints = false
   }
   storage "raft" {
     path = "/openbao/data"
     node_id = "openbao-drill-0"
   }
   seal "static" {
     current_key_id = "lab53-1"
     current_key = "env://BAO_UNSEAL_KEY"
   }
   ```

   The second listener is the same loopback break-glass listener the live config has (port 8210), added in the second and third runs only.

7. The pod ran `bao server -config=/config/config.hcl` as uid/gid 1000 (the CronJob's uid, which owns the snapshot files, mode 0600), `runAsNonRoot`, all capabilities dropped, `seccompProfile: RuntimeDefault`, `BAO_UNSEAL_KEY` from the copied Secret, requests 100m CPU and 256Mi, memory limit 512Mi.

## Steps and results (TESTED)

The drill was run three times because I lost the timing in the first run and needed the break-glass listener for the second half of the checks. Each run started from a fresh pod and an empty `emptyDir`.

```text
kubectl --context platform create namespace openbao-drill
<copy openbao-unseal, see Setup 3>
kubectl --context platform apply -f drill.yaml                      # ConfigMap + Pod
kubectl --context platform -n openbao-drill wait --for=condition=Ready pod/openbao-drill-0
kubectl ... exec openbao-drill-0 -- ls -l /backups/openbao-snapshots   # 'latest' and the newest .snap are readable
kubectl ... exec openbao-drill-0 -- bao operator init -recovery-shares=1 -recovery-threshold=1 -format=json > ~/.cache/catalyst-agent/drill/init.json   # mode 0600
kubectl ... exec -i openbao-drill-0 -- sh -c 'BAO_TOKEN=$(cat) bao operator raft snapshot restore -force /backups/openbao-snapshots/<newest>.snap' < ~/.cache/catalyst-agent/drill/root-token
```

- The init root token reached the pod on stdin only, never in an argument.
- Before the restore: `initialized=true sealed=false`, `Seal Type static`, `Recovery Seal Type shamir`.
- After the restore: `initialized=true sealed=false` (the node re-reads its barrier with the same static key and unseals; the log shows `unsealed with stored key`).
- The restore replaced the drill's own initial root token and recovery configuration with the live ones from the snapshot, as expected.

### Checks that need no admin: AppRole login with the live `pulumi` credentials

The role-id and secret-id came from `~/.config/catalyst-agent/openbao-approle-{role-id,secret-id}` and reached the pod as JSON on stdin (built with `jq --rawfile`). Only PASS/FAIL was printed.

| Check                                                                                                                                                                       | Result    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `auth/approle/login` with the live `pulumi` role-id and secret-id succeeds on the restored instance                                                                         | PASS      |
| sha256 of the role-id used for the login equals sha256 of the live role-id file                                                                                             | PASS      |
| KV `secret/platform/canary/hello`, field `value`: sha256 equals sha256 of `hello`                                                                                           | PASS      |
| `auth/kubernetes/login` with a bogus JWT: role `eso-platform` is accepted by the role lookup (the error is not `invalid role name`), same for `refresher` and `snapshotter` | PASS (x3) |
| Negative control: role `no-such-role-drill` returns `invalid role name`                                                                                                     | PASS      |

Caveat on the role-id check: the login uses the same file that the hash is taken from, so it is the successful login that proves the restored role has this id. The hash line adds nothing by itself.

One check of mine was wrong and is not counted: an unauthenticated login on a mount that does not exist returns 403, not `unsupported path`, so the script reported `FAIL negative control mount`. The Kubernetes mount is proved by the role negative control above (only an existing mount answers `invalid role name`), and by the admin checks below. I filtered that line out of the second run's output; the first run shows it.

The `pulumi` token carries only the policy `pulumi-writer` (`secret/data/*`, `secret/metadata/*`, `auth/token/lookup-self`), so it cannot list policies, auth mounts or token roles. Those needed admin.

### Checks that need admin: break-glass on the restored instance

After a restore the init root token no longer exists, so admin has to come from the recovery key held by the live instance (it is part of the restored recovery configuration). This was approved for this drill by the supervisor session, which allowed reading only the one Parameter Store parameter `/lab53/platform/openbao/recovery-key` as `user/catalyst-agent`, piped straight to the drill pod, never printed or written down.

```text
( . ~/.config/catalyst-agent/env; aws ssm get-parameter --name /lab53/platform/openbao/recovery-key --with-decryption --query Parameter.Value --output text ) |
  kubectl ... exec -i openbao-drill-0 -- sh -c "<gen.sh>"            # legacy generate-root on 127.0.0.1:8210, prints "<encoded token> <otp>"
  | bun decode.ts                                                      # decodeRootToken from tools/openbao-init.ts, token file mode 0600
kubectl ... exec -i openbao-drill-0 -- sh -c "<checks.sh>" < ~/.cache/catalyst-agent/drill/admin-token
```

| Check                                                                                                                                                                                                     | Result    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `sys/generate-root` (legacy API on the loopback listener) with the live recovery key yields a working root token on the restored instance                                                                 | PASS      |
| Policies `canary`, `downstream-external`, `downstream-internal`, `oidc-pusher`, `platform-read`, `pulumi-writer`, `refresher`, `snapshot` (the file names in `clusters/platform/infra/openbao/policies/`) | PASS (x8) |
| Secrets mount `secret/`                                                                                                                                                                                   | PASS      |
| Auth backends `kubernetes/`, `approle/`, `token/`                                                                                                                                                         | PASS (x3) |
| Kubernetes auth roles `eso-platform`, `refresher`, `snapshotter` listed                                                                                                                                   | PASS (x3) |
| AppRole role `pulumi` listed                                                                                                                                                                              | PASS      |
| Token roles `downstream-internal` and `downstream-external` exist with `allowed_policies` naming their own policy                                                                                         | PASS (x2) |
| Canary hash again, with the root token                                                                                                                                                                    | PASS      |

Policy bodies were not compared with the repo files, only the names (as the task asked).

This also shows that `bun run openbao-init --generate-root` works on an instance restored from a snapshot: the recovery key kept in Parameter Store opens the restored barrier's generate-root. The drill used its own copy of the same flow, because the live tool targets the live pod.

## Cleanup (TESTED)

```text
shred -u ~/.cache/catalyst-agent/drill/{init.json,root-token,admin-token,init.err}
kubectl --context platform delete namespace openbao-drill --wait=true
kubectl --context platform get ns openbao-drill        # Error from server (NotFound)
```

The namespace was confirmed gone, and no PersistentVolume with `drill` in its name exists. No snapshot was deleted or written. Nothing was changed in namespace `openbao`, in AWS (one read of the recovery key parameter, plus `sts get-caller-identity`, which printed `user/catalyst-agent`), or in Pulumi.

## Gotchas

1. **The restore needs a freshly initialised target.** `bao operator raft snapshot restore -force` is an authenticated call, so the throwaway must be initialised first (`operator init`) and the init root token is the only credential. The restore then replaces that token, the recovery configuration, every auth mount and every policy.
2. **Run the restore from inside the pod,** against a snapshot file the pod can read. The CLI streams the local file to the server, so there is nothing to `kubectl cp`. Mounting the NAS export read-only worked; the snapshot has mode 0600 and owner uid 1000, so the pod has to run as uid 1000 (the CronJob's uid).
3. **PodSecurity warning on apply:** `restricted:latest` warns that an `nfs` volume is not a restricted volume type. It only warns in this namespace, and the pod was admitted.
4. **`bao operator generate-root -decode` fails on the loopback listener** with a 403 (`Error getting root generation status`) because the CLI calls the status endpoint of the newer API, which stays disabled even with `disable_unauthed_generate_root_endpoints = false`. This is the limitation documented in `clusters/platform/infra/openbao/README.md` (section on `--generate-root`, READ). Decode on the workstation with `decodeRootToken` from `tools/openbao-init.ts`, which is what the live tool does. My first two break-glass attempts failed on this; each left an unused root token in the throwaway, which went away with the namespace.
5. **A restore revokes leases that expired since the snapshot.** The drill log shows four revoked `auth/kubernetes/login` and `auth/approle/login` leases right after the restore. Any token issued after the snapshot (ESO's, the refresher's, Pulumi's) does not exist in a restored instance, so clients log in again. The AppRole secret-id survives because it is in the snapshot (the secret-id login passed).
6. **The pulumi AppRole is too narrow for verification** by design, so the post-restore checks that matter most for the config (policies, token roles) need the recovery key. A drill without Parameter Store access can only prove the KV data, the AppRole and the Kubernetes roles.
7. **The `kubernetes` auth config is restored as it was** (including `kubernetes_host`). It was not exercised end to end here, because a real login needs a token from a live ServiceAccount; the drill only proved that the roles exist. ASSUMED: if the new cluster's API server answers on a different address, that config needs rewriting (see below).
8. The first run's timing was lost (the shell had no `bc`); the numbers above are from runs two and three.

## What a real disaster restore into a NEW cluster would additionally need

Findings in this section that go beyond the drill are ASSUMED unless marked READ. A rehearsal on a new cluster has not been run.

1. **The static unseal key.** It is the only thing that opens the barrier. It is the bootstrap secret `openbaoUnsealKey` (`packages/k8s/bootstrap-secrets.ts`), read by `unsealSecret()` in `packages/shared-apps/openbao.ts` (READ), and the plan says it is also recoverable from Pulumi state. Without it the snapshot is unreadable. The drill reused the key from the live Secret; a real recovery must restore the same key into `openbao/openbao-unseal` first (the `openbao-unseal` ExternalSecret does it once ESO can read Parameter Store), and keep `current_key_id = "lab53-1"`.
2. **The recovery key** from Parameter Store (`/lab53/platform/openbao/recovery-key`) to open break-glass afterwards, because the init root token is replaced by the restore. The drill proved that route works on a restored instance.
3. **The snapshot itself.** It sits on the NAS at `backups/openbao-snapshots/` (28 kept, one every 6 hours, READ in `packages/shared-apps/openbao.ts`). A new cluster has to reach the NAS export (`192.168.53.120:/mnt/tank/data`) or someone has to copy the file onto the workstation and into the pod. The volsync restic repository of `data-openbao-0` is a second copy of the raft data (READ: `buildBackupResources` in the same file); it was not exercised.
4. **A running, initialised OpenBao of the same major.minor or newer** with the same seal block, deployed by Flux (the HelmRelease), then `bao operator init -recovery-shares=1 -recovery-threshold=1` once and `restore -force` with the init root token, as in the drill. The new node id does not have to match: the drill used `openbao-drill-0` against a snapshot taken from `openbao-0`.
5. **TLS and the internal CA.** The listener certificate `openbao-tls` is issued by the `internal-ca` ClusterIssuer; cert-manager and its CA secret must exist before OpenBao answers on `bao.int.lab53.net`. The CA material is not part of the snapshot. The drill used plain HTTP on loopback and so did not exercise this.
6. **Dependencies the platform cold start must provide first:** Flux, ESO with the Parameter Store store (for the unseal Secret), cert-manager and trust-manager, truenas-csi (for the data PVC), the Gateway and DNS for `bao.int.lab53.net`. The paper drill in the plan (section 7) is the place to check these against `dependsOn`.
7. **Re-point the Kubernetes auth config** if the new cluster's API server differs: `auth/kubernetes/config` holds `kubernetes_host`, which defaults to the in-cluster `https://kubernetes.default.svc:443` (`clusters/platform/infra/openbao/settings.ts`, READ), so a rebuilt platform cluster probably needs no change. A Pulumi apply of `clusters/platform/infra/openbao` reconciles it, using the AppRole credentials, which are in the snapshot. A changed reviewer token or CA would leave the restored config stale until then.
8. **Downstream clusters and ESO** reconnect through the refresher (tokens expire in an hour, plan risk table) and ESO's `eso-platform` login; until then the downstream `openbao` stores report `InvalidProviderConfig` and existing Kubernetes Secrets keep working.
9. **Anything written after the last snapshot is lost,** up to six hours of changes. Pulumi owns the KV data and re-applies it from its state, so the loss is limited to values written outside Pulumi; nothing is meant to be.
10. **Remove the hand-made pieces afterwards:** the drill's init root token, recovery key copy and any generated root token must be revoked or deleted, and `bun run openbao-init --revoke-root` run again if a new root token was generated.

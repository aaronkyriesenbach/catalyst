# OpenBao adoption and AWS Secrets Manager migration plan

Status: plan, written 2026-12-21 after spike S8 (`docs/platform-spikes/s8-openbao.md`). Nothing in this plan has been executed. Standing orders for the agents that execute it are in `docs/agent-prompts/openbao-migration.md`.

Evidence labels: **TESTED** (ran in the S8 rig or against the live account today), **READ** (repo or upstream documentation, not run), **ASSUMED** (my inference; verify before relying on it).

## 1. Outcome

| Today                                                                    | End state                                                                                                                                           |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 44 Secrets Manager secrets (about $17.60/month at the usual $0.40 each)  | 0 Secrets Manager secrets. 9 Parameter Store parameters (8 standard, 1 advanced).                                                                   |
| Every cluster reads AWS through its own IRSA role                        | Only the platform's ESO talks to AWS. `internal-eso` and `external-eso` roles, their OIDC providers and S3 issuer documents are removed.            |
| Intermediate CA private keys sit in a Kubernetes Secret on every cluster | The platform keeps the Pulumi-issued intermediate (bootstrap). Internal and external intermediates are generated inside OpenBao and never exported. |
| OIDC client secrets pushed into each downstream cluster's `oidc-secrets` | Pushed into OpenBao KV and read through the same store (separate follow-up, section 9).                                                             |

Remaining AWS cost estimate: about $0.05/month for one advanced parameter, plus the `lab53-pki` KMS key ($1/month, the Pulumi secrets provider of `lab-pki`; out of scope). ASSUMED: standard SecureString parameters with the AWS-managed `aws/ssm` key cost nothing; verify in Phase 1.

## 2. Facts established

TESTED or read from the live environment on 2026-12-21:

- The AWS CLI runs as the account **root user** (`arn:aws:iam::623332323319:root`, access key in `~/.aws`). This is the main autonomy risk (section 4.1).
- 44 secrets exist, all mapped to exactly one Pulumi stack (`platform-secrets` 15, `internal-secrets` 11, `external-cluster-secrets` 12, `lab-pki` 3, `omni-platform` 3). Every value is derivable from Pulumi config or state, so migration never needs to read an AWS value.
- Parameter Store holds 0 parameters today. IAM has roles `platform-eso`, `internal-eso`, `external-eso` (policy `SecretsManagerRead`, resource `secret:lab53/<cluster>/*`) and users `apprise-platform`, `authentik-platform`, `omni-backup`.
- Bootstrap-tier value sizes in bytes: etcd encryption key **6642** (over the 4096 standard limit; needs the advanced tier), platform `internal-ca` 2600, all others under 100. Sizes only; no value was printed.
- Each cluster has 3 nodes. The platform has `truenas-iscsi` (Retain) and `truenas-iscsi-scratch` (Delete) StorageClasses. The platform's restic-server writes to the NAS (`backups/volsync-platform`).
- Cilium runs in tunnel mode with IPv4 masquerade on in all three clusters, so OpenBao sees downstream **node** addresses.
- The workstation reaches the platform internal Gateway (`zot.int.lab53.net` returns 200, `auth.lab53.net` returns 302). UniFi already allows internal-cluster and external-cluster to `10.53.30.50:443`, and the platform to both downstream API VIPs on 6443.
- GitHub: `gh` is authenticated with `repo` scope. `master` requires the `verify` check and has no required signatures; auto-merge and squash merge are enabled. A merge to `master` publishes each cluster's artifact (`publish.yml`), so **a merge is a production deploy**.
- OpenBao 2.7.4 and the `openbao/openbao` Helm chart 0.30.9 exist (chart repo `https://openbao.github.io/openbao-helm`). cert-manager is v1.22.0 and ESO chart 2.15.0 (`packages/versions/versions.ts`).
- Tools present: `kubectl`, `helm`, `kind`, `docker`, `bun`, `pulumi`, `aws`, `gh`, `jq`. There is no `bao` or `openssl` binary; use `kubectl exec` into the pod or the container images.
- `pi-subagents` is installed (roles: `worker`, `reviewer`, `scout`, `researcher`, `oracle`, `evidence-auditor`, `delegate`).

## 3. Target architecture

```text
Omni cluster         Pulumi writes etcd key and the omni-dex OIDC secret to Parameter Store
Platform cluster
  ESO (IRSA) ------> Parameter Store: 9 bootstrap parameters (truenas-csi, cert-manager, external-dns,
                     volsync, OpenBao unseal key, ...)
  OpenBao (static seal, raft on iSCSI, behind the internal Gateway, TLS from cert-manager)
    KV v2 "secret": platform, internal, external secrets (33 entries)
    PKI mounts pki-internal, pki-external (intermediates generated inside OpenBao)
    Auth: Kubernetes (platform only), AppRole (Pulumi), token roles downstream-<cluster>
  token refresher (CronJob) --mints--> orphan token per downstream cluster, 1h TTL
  ESO PushSecret ---------------------> downstream cluster, existing trusted-issuer push path
Downstream clusters
  ClusterSecretStore "openbao" (tokenSecretRef) for ESO, ClusterIssuer type "vault" for cert-manager
```

Design rules, all from S8:

1. Downstream clusters hold no AWS access and no OpenBao auth method. They hold one short-lived OpenBao token that the platform pushes.
2. Anything required to bring up OpenBao itself stays in Parameter Store: the storage driver credentials, the certificate path, DNS, the OpenBao backup password and the unseal key.
3. Roots of trust stay outside OpenBao: the PKI root key in `lab-pki`, every supplied credential in Pulumi config.
4. Pulumi remains the system of record. OpenBao KV is a projection of Pulumi state, so losing OpenBao is a rebuild, not a data loss.

## 4. What autonomous execution needs

### 4.1 Access and credentials

| Need                       | State                                                        | Action required before Phase 1                                                                                                                                                                                                                                                                    |
| -------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AWS identity for the agent | Root user keys (TESTED)                                      | Create a dedicated IAM principal for agents with least privilege (Secrets Manager and SSM under `lab53/*` and `/lab53/*`, the `*-eso` roles and policies, the `lab53-oidc` bucket, the OIDC providers). Switch the CLI profile to it, then deactivate the root key. **A human step** (task P0.1). |
| Pulumi Cloud               | Logged in, one organisation (TESTED)                         | None. Record the six stack names the agent may touch in the approvals file.                                                                                                                                                                                                                       |
| Kubernetes                 | Contexts `platform`, `internal`, `external`, `omni` (TESTED) | None. The agent must never use the `omni` context for changes outside `clusters/omni`.                                                                                                                                                                                                            |
| GitHub                     | `gh` with `repo` scope (TESTED)                              | Decide the merge policy (D2).                                                                                                                                                                                                                                                                     |
| OpenBao (from Phase 2)     | Does not exist                                               | An AppRole for Pulumi, created during bootstrap (task P2.6). Role ID and secret ID live in `~/.config/catalyst-agent/` (mode 0600), never in the repo or in Pulumi config.                                                                                                                        |
| Scratch space              | None                                                         | `~/.cache/catalyst-agent/` (mode 0700), cleaned after each task. Secret material never touches the repo or `/tmp`.                                                                                                                                                                                |
| Reachability to OpenBao    | Gateway reachable from workstation                           | Verify `bao.int.lab53.net` resolves after external-dns runs (task P2.8).                                                                                                                                                                                                                          |

### 4.2 Decisions with recommended defaults

The agent proceeds on the default unless you change it. D1 is not skippable.

| ID  | Decision                                | Default                                                                                                                                                                                                                                            |
| --- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Agent AWS identity                      | New least-privilege principal; deactivate root keys (human).                                                                                                                                                                                       |
| D2  | Merge policy                            | The agent opens PRs and enables auto-merge itself once `verify` is green and an independent `reviewer` subagent has approved. Gate PRs (D3) wait for you.                                                                                          |
| D3  | Approval gates                          | G1 root-key retirement, G2 first merge that deploys OpenBao, G3 each cluster's secret cutover, G4 each PKI cutover, G5 every deletion of an AWS or Pulumi-state resource. G2 to G5 are pre-approved by the operator once G1 is done (section 4.4). |
| D4  | OpenBao topology                        | One replica, raft on iSCSI, raft snapshots plus VolSync. Three-node HA is Phase 8. Upgrades cause a short outage with the Recreate strategy; consumers tolerate one token TTL.                                                                     |
| D5  | Token TTL and schedule                  | 1 hour TTL, refreshed every 20 minutes (the `push-token-refresher` values), `token_explicit_max_ttl=2h` on every token role.                                                                                                                       |
| D6  | Custody of the recovery key and root    | The agent writes the recovery key to Parameter Store at `/lab53/platform/openbao/recovery-key`, readable only by the agent principal (not by `platform-eso`), and revokes the initial root token after bootstrap.                                  |
| D7  | Pulumi to OpenBao authentication        | AppRole, CIDR-bound to the admin workstation, 1 hour tokens.                                                                                                                                                                                       |
| D8  | Parameter Store tier for the 6.6 KB key | Advanced tier ($0.05/month) for `/lab53/omni/omni/etcd-encryption-key`; standard for the rest.                                                                                                                                                     |
| D9  | Soak windows                            | None. In-session verification replaces waiting (section 4.4).                                                                                                                                                                                      |
| D10 | Shared secrets                          | The rustnzb API key lives once at `secret/shared/rustnzb/api-key`; both downstream policies read it. UniFi keys stay per cluster.                                                                                                                  |
| D11 | Renovate                                | OpenBao chart and image go on the denylist (PR only). OpenBao has had security releases in each of the last three patch versions.                                                                                                                  |
| D12 | The platform's intermediate CA          | Stays Pulumi-issued in Parameter Store (the bootstrap path). Moving it to OpenBao is Phase 8.                                                                                                                                                      |
| D13 | OpenBao listener TLS                    | TLS with a cert-manager certificate from the platform `internal-ca`, plus a `BackendTLSPolicy` on the Gateway (the `appliance-proxies` pattern). Clients use `https://bao.int.lab53.net`.                                                          |

### 4.3 Guardrails the agents operate under

- Secret values never appear in a prompt, a log, a commit, a PR or a subagent brief. Comparisons use hashes (section 7). Standing orders in `docs/agent-prompts/openbao-migration.md`.
- A task that changes manifests changes the `render-flux --check` hash and says so. A task labelled refactor must not.
- Nothing is deleted until the in-session checks in section 4.4 show it unused. Until Phase 7, every Secrets Manager secret and Pulumi resource that a rollback needs is still there.
- Subagents do not receive credentials they do not need, but they inherit the shell environment. This is a limit of the tool: I rely on instructions, not isolation, so only `worker` subagents run Pulumi or `kubectl` writes, and only in the lane that owns them.

### 4.4 Operating mode (decided 2026-12-21)

Once G1 is done (the human step in P0.1), the operator has pre-approved everything else: gates G2 to G5 are treated as approved and there are no soak windows. A short outage during a cutover is accepted. Verification replaces waiting:

- A changed object is Ready, and for a Secret the key hashes equal the old values.
- A token-related change has seen at least two refresh cycles and one Flux reconcile.
- A deletion happens only after the Phase 7 prerequisites hold, with a 7-day recovery window on Secrets Manager secrets, one resource class per apply.

The stop conditions in the standing orders still apply. When one triggers, the agent stops and reports instead of pushing on.

## 5. Phases

Each task has an ID, an owner (**me** or a subagent role), dependencies, and acceptance criteria. Parallel lanes are marked.

### Phase 0: preparation (one session)

| ID   | Task                                                                                                                                                                                                                                                                                                         | Owner              | Depends | Done when                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ | ------- | ------------------------------------------------------------------------------------------------------------------ |
| P0.1 | Create the agent IAM principal in `infra/aws/foundation` (Pulumi), configure a CLI profile, deactivate the root key. Human approval (G1).                                                                                                                                                                    | me, then you       |         | `aws sts get-caller-identity` shows the new principal; root key inactive; all later `aws` calls use the profile.   |
| P0.2 | Baseline: record `bun run render-flux <cluster> --check` hashes for all four Flux clusters, `pulumi stack export` of the six stacks to `~/.cache/catalyst-agent/baseline/`, the secret inventory (names only), and the Gatus status.                                                                         | scout              |         | Baseline file written; no secret values inside.                                                                    |
| P0.3 | Drift check: `pulumi refresh --diff` and `pulumi preview` on each secrets stack. Any drift is resolved before migration so Pulumi's view equals AWS.                                                                                                                                                         | worker (read-only) | P0.1    | Preview shows no changes.                                                                                          |
| P0.4 | Extend the S8 rig: apply the OpenBao configuration with the Pulumi Vault provider (mounts, policies, token roles, Kubernetes and AppRole auth, PKI mounts, intermediate CSR signed by a Pulumi root), a static seal key passed as hex through `env://`, a TLS listener, and the OpenBao chart 0.30.9 values. | worker             |         | `check.sh` still passes; `pulumi up` is idempotent against the rig; the chart renders with a static seal and raft. |
| P0.5 | Settle D1 to D13 with you (this document is the proposal).                                                                                                                                                                                                                                                   | me                 |         | `docs/openbao-adoption-approvals.md` records the choices.                                                          |

### Phase 1: Parameter Store for the bootstrap tier (about one session)

Keeps Secrets Manager running in parallel; nothing is removed.

| ID   | Task                                                                                                                                                                                                                                                                | Owner  | Depends    | Done when                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------- | -------------------------------------------------------------------------------------------------- |
| P1.1 | Foundation Pulumi: add an `ssm:GetParameter*` policy for `parameter/lab53/<cluster>/*` to the existing `*-eso` roles, excluding `/lab53/platform/openbao/recovery-key`. Add an `aws.ssm` write path to `ownedSecretWriter` (SecureString, advanced tier by option). | worker | P0.3       | `pulumi preview` adds only policies; no replacement.                                               |
| P1.2 | Code: `buildAwsParameterStore` and `AWS_PS_STORE` next to the existing store builder; the `externalSecrets()` factory emits both stores; a store-agnostic `secretRef` helper replaces direct `awsRemoteKey` strings for bootstrap secrets. Unit tests.              | worker | P0.4       | Typecheck, `bun test` and `render-all` pass; refactor steps keep hashes identical.                 |
| P1.3 | Pulumi: dual-write the 7 bootstrap secrets (plus the two new OpenBao parameters, section 5 Phase 2) to Parameter Store under `/lab53/<cluster>/<namespace>/<name>`; the omni stack writes the etcd key (advanced) and the omni-dex OIDC secret.                     | worker | P1.1       | Parameters exist; byte-for-byte equal to the Secrets Manager values (hash comparison).             |
| P1.4 | Canary: one ExternalSecret on the platform reading a canary parameter, proving IRSA, the `aws/ssm` key without extra KMS permissions, and JSON `property` extraction. ASSUMED until tested.                                                                         | me     | P1.2       | Canary Ready; if it fails, fix the policy or key choice before continuing.                         |
| P1.5 | Switch the platform's bootstrap ExternalSecrets (truenas-csi, cert-manager token and internal-ca, external-dns UniFi key, restic password in `buildBackupResources`) and authentik's omni-dex client secret to the Parameter Store.                                 | worker | P1.3, P1.4 | Each target Secret's data hashes equal the previous values; no pod restart; ExternalSecrets Ready. |

Rollback: revert the PR; the Secrets Manager values are untouched.

### Phase 2: OpenBao on the platform, no consumers (about two sessions)

| ID   | Task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Owner  | Depends          | Done when                                                                                                             |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------------- | --------------------------------------------------------------------------------------------------------------------- |
| P2.1 | Versions and Renovate: `helmCharts.openbao`, the image entry, the `@pulumi/vault` dependency; denylist rule (D11). `bun run check-versions`.                                                                                                                                                                                                                                                                                                                                                                               | worker | P0.4             | check-versions and typecheck pass.                                                                                    |
| P2.2 | Pulumi (`platform-secrets`): generate the 32-byte unseal key and write it to Parameter Store (`/lab53/platform/openbao/unseal-key`, hex). Never output it.                                                                                                                                                                                                                                                                                                                                                                 | worker | P1.3             | Parameter exists; value not in state output.                                                                          |
| P2.3 | Shared app `packages/shared-apps/openbao.ts` and `clusters/platform/apps/openbao.ts`: HelmRelease, ExternalSecret for the unseal key (env), cert-manager `Certificate`, iSCSI PVC, `HTTPRoute` plus `BackendTLSPolicy` at `bao.int.lab53.net`, network policy (ingress from the Gateway and the consumer namespaces, egress to the API server), VolSync `backup: true`, Gatus targets (seal status, health), `dependsOn` truenas-csi, cert-manager, external-secrets, volsync, gateways. Rendered `autoSync: false` first. | worker | P2.1, P2.2, P1.5 | `render-flux platform --app openbao` is valid; `validate`, `render-charts`, tests pass.                               |
| P2.4 | Raft snapshot CronJob writing to the NAS (NFS export used by restic-server) and an alert if the newest snapshot is older than 26 hours.                                                                                                                                                                                                                                                                                                                                                                                    | worker | P2.3             | Snapshot present after a manual run; Gatus check wired.                                                               |
| P2.5 | Merge P2.3 and P2.4, resume the app, initialise OpenBao with `tools/openbao-init.ts` (new): `bao operator init` through `kubectl exec`, writing the recovery key straight to Parameter Store and the initial root token to a 0600 file, nothing printed.                                                                                                                                                                                                                                                                   | me     | P2.3, P2.4       | OpenBao unsealed; recovery key stored; init output scrubbed from scratch.                                             |
| P2.6 | Pulumi project `clusters/platform/infra/openbao` (project `openbao-config`): KV v2, policies (per-cluster downstream, refresher, platform ESO, OIDC pusher, Pulumi writer), Kubernetes auth for the platform, AppRole for Pulumi, token roles `downstream-internal` and `downstream-external` (`orphan`, `token_explicit_max_ttl`), audit device. Then revoke the initial root token.                                                                                                                                      | worker | P2.5             | `pulumi up` idempotent; the root token is revoked; recovery key can regenerate one (tested once, then revoked again). |
| P2.7 | DR drill 1: snapshot the live OpenBao, restore into a throwaway namespace on the platform with the same unseal key, verify KV and auth config, delete the namespace.                                                                                                                                                                                                                                                                                                                                                       | worker | P2.6             | Drill transcript (no values) saved to `docs/platform-spikes/`; restore time recorded.                                 |
| P2.8 | Platform ESO gets an `openbao` store (Kubernetes auth). Canary KV entry written by Pulumi and read by an ExternalSecret.                                                                                                                                                                                                                                                                                                                                                                                                   | worker | P2.6             | Canary Ready on the platform.                                                                                         |

### Phase 3: token distribution and downstream stores (about one session)

| ID   | Task                                                                                                                                                                                                                                                                                              | Owner  | Depends | Done when                                                                                       |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------- | ----------------------------------------------------------------------------------------------- |
| P3.1 | Refresher: a TypeScript script and builder in the OpenBao shared app (Kubernetes auth login, create one token per cluster from `downstream-<cluster>`, write `openbao-token-<cluster>` on the platform), with unit tests using an injected HTTP client. Role limited to those Secrets.            | worker | P2.8    | Tests pass; one manual job produces tokens; boundary checks from S8 results 7 and 8 reproduced. |
| P3.2 | Platform side: a second `buildRemoteNamespaceStore` and `PushSecret` per downstream cluster for the `openbao-token` namespace, reusing the existing `push-<cluster>-token` bearer.                                                                                                                | worker | P3.1    | PushSecret Synced for internal and external.                                                    |
| P3.3 | Downstream shared app `openbao-client`: namespace and pusher Role (`buildPushReceiver`), `ClusterSecretStore openbao` (`vault` provider, `tokenSecretRef`), a copy of the token into the `cert-manager` namespace, network egress to `bao.int.lab53.net:443`. Rendered for internal and external. | worker | P3.2    | Both downstream stores report Valid; the canary KV entry is read on each cluster.               |
| P3.4 | Heartbeat and alerts: Gatus checks for token age, store validity and the refresher; Apprise route. Failure injection: stop the refresher, expect an alert within one TTL, resume, expect recovery.                                                                                                | worker | P3.3    | Alert fired and cleared in a drill.                                                             |

### Phase 4: move the 33 KV secrets (about three sessions, one cluster per session)

Order: **internal**, then **external**, then **platform** (smallest consequence first; the platform apps that gate OpenBao are already on Parameter Store).

Per secret, the worker follows one procedure (a task per cluster, executed secret by secret):

1. Pulumi: add a KV write next to the existing Secrets Manager write (dual-write). Path `secret/<cluster>/<namespace>/<name>`, same JSON document as today. Shared secrets use `secret/shared/...`.
2. Verify the KV value equals the Secrets Manager value by hash.
3. Code: change that app's `ExternalSecret` store to `openbao` and its key to the KV path. The generated Kubernetes Secret must keep identical keys.
4. After Flux applies, hash each key of the old and new Secret and compare. A mismatch stops the task.
5. For platform apps that must start before OpenBao is reachable, add `dependsOn: ["openbao"]`.

Verify (section 4.4) before the next cluster. Rollback: revert the PR, which restores the Secrets Manager ExternalSecret.

### Phase 5: PKI (about two sessions)

| ID   | Task                                                                                                                                                                                                                                                                                                                                                                                                                                | Owner  | Depends    | Done when                                                                                   |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------- | ------------------------------------------------------------------------------------------- |
| P5.0 | Trust bundle source: on all three clusters `internal-root-ca-bundle` takes its `ca.crt` from the `internal-ca` Secret (TESTED: all three Bundles are Synced from it), so retiring that Secret on the downstream clusters would remove the trust anchor. Commit the root certificate (public data) as a file in `packages/shared-apps/cert-manager/` and switch the Bundle source to a ConfigMap rendered from it, on every cluster. | worker | P2.3       | Bundles stay Synced with a byte-identical `ca.crt` (hash equal); done before P5.2.          |
| P5.1 | `infra/pki`: keep the root; for each downstream cluster, create the `pki-<cluster>` mount, have OpenBao generate the intermediate CSR, sign it with the existing root (`tls.LocallySignedCert`), set it back. Roles are written in full (`require_cn=false`, `key_type=ec`, domain limits). CRL and AIA URLs point at `https://bao.int.lab53.net`.                                                                                  | worker | P2.6       | Intermediates present; chain verifies to the root.                                          |
| P5.2 | cert-manager shared app: for downstream clusters the `internal-ca` ClusterIssuer becomes a `vault` issuer using the pushed token, keeping the name so no Certificate changes. The platform keeps the `ca` issuer.                                                                                                                                                                                                                   | worker | P5.1, P3.3 | Render diff shows only the issuer; certificates renew on schedule.                          |
| P5.3 | Cutover per cluster: merge, force one renewal (`cmctl`-style annotation) of a canary Certificate, verify chain, CRL and OCSP, then renew the rest.                                                                                                                                                                                                                                                                                  | me     | P5.2       | All Certificates Ready; chain verifies to the root; a revoked canary shows in CRL and OCSP. |
| P5.4 | Remove `publishIntermediate` for internal and external in `lab-pki`; the two `internal-ca` secrets are deleted in Phase 7.                                                                                                                                                                                                                                                                                                          | worker | P5.3       | Preview shows only the planned removal.                                                     |

### Phase 6: OIDC rework

Run the prompt `~/downloads/openbao-oidc-rework-prompt.md` after Phase 4 completes. It replaces the `oidc-secrets` namespace and the `k8s-oidc-secrets` store with KV reads.

### Phase 7: decommission Secrets Manager and downstream IRSA

Deletions, pre-approved (section 4.4). Prerequisite: no ExternalSecret references the old store, and CloudTrail shows no `GetSecretValue` calls from the clusters for at least one ExternalSecret refresh interval (1 hour) after the last cutover.

| ID   | Task                                                                                                                                                                                                             | Owner  | Done when                                                                                        |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------ |
| P7.1 | Remove the Secrets Manager store, `AWS_STORE`, `awsRemoteKey` and the dual-write. Update `AGENTS.md`, the cluster `AGENTS.md` files, runbooks and `docs/network.md`.                                             | worker | `rg "aws-secrets-manager"` finds nothing outside history; docs updated.                          |
| P7.2 | Remove downstream IRSA: `internal-eso` and `external-eso` roles and policies, their IAM OIDC providers, the S3 documents and the cluster entries in `site.irsa.clusters`; stop `tools/publish-jwks.ts` for them. | worker | Preview shows only those removals; the platform role is untouched.                               |
| P7.3 | Pulumi: clear `protect` on the 44 secret resources (one apply), then remove them. Use a 7-day recovery window. Whether deleted secrets bill during the window: ASSUMED not; check the first invoice.             | worker | `aws secretsmanager list-secrets` is empty after the window; `--include-planned-deletion` empty. |
| P7.4 | Update the cost note in `docs/`, close the tracking issues.                                                                                                                                                      | me     | Documents current.                                                                               |

### Phase 8: hardening (optional, after the cutover)

Three-node raft; an OpenBao OIDC login through authentik for the UI; the platform intermediate moved into OpenBao; ACME for appliances (needs verification of Proxmox, TrueNAS and UniFi support); static-seal key rotation; migration to a KMS seal if wanted; shipping the audit log.

## 6. Secret ledger

The destination of each of the 44 current secrets. Paths are final unless a decision above changes them.

| Count | Secrets                                                                                                                                                                                                                                                                                                         | Destination                                                                                          |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 7     | `omni/omni/etcd-encryption-key` (advanced tier), `platform/authentik/oidc-client-omni-dex`, `platform/truenas-csi/truenas-api-credentials`, `platform/cert-manager/cloudflare-api-token`, `platform/cert-manager/internal-ca`, `platform/external-dns/unifi-api-key`, `platform/volsync-system/restic-password` | Parameter Store `/lab53/<cluster>/<namespace>/<name>`                                                |
| 2 new | OpenBao unseal key, OpenBao recovery key                                                                                                                                                                                                                                                                        | Parameter Store `/lab53/platform/openbao/...`                                                        |
| 11    | Platform: apprise (pushover, ses), authentik (secret key, smtp, oidc-client-tailscale), cloudflared tunnel, external-cert-deployer (proxmox, truenas, unifi), external-dns Cloudflare token, zot ghcr                                                                                                           | OpenBao KV `secret/platform/<namespace>/<name>`                                                      |
| 10    | Internal: cert-manager Cloudflare token, external-dns UniFi key, holyarrs (nzbgeek, nzblife), nugsdl, rustnzb (api-key, eweka, newshosting), truenas-csi, restic password                                                                                                                                       | OpenBao KV `secret/internal/<namespace>/<name>` (rustnzb api-key at `secret/shared/rustnzb/api-key`) |
| 12    | External: bookorbit (astrolabe-admin, book-request-key, nzbgeek, nzblife), cert-manager Cloudflare token, cloudflared tunnel, external-dns (Cloudflare, UniFi), immich-db, jellarr, truenas-csi, restic password                                                                                                | OpenBao KV `secret/external/<namespace>/<name>`                                                      |
| 2     | `internal` and `external` `cert-manager/internal-ca`                                                                                                                                                                                                                                                            | Replaced by OpenBao PKI; deleted in Phase 7                                                          |
| 1     | `external/bookorbit/rustnzb-api-key`                                                                                                                                                                                                                                                                            | Merged into the shared rustnzb key; deleted in Phase 7                                               |
| 1     | `omni/omni/dex-admin-password`                                                                                                                                                                                                                                                                                  | Dropped (already a stack output); deleted in Phase 7                                                 |

Sum: 7 + 11 + 10 + 12 + 2 + 1 + 1 = 44. The 2 new parameters are additions. A `tools/check-secret-inventory.ts` (task P1.2) fails the build when an app references a key that no inventory lists, or an inventory entry has no consumer.

## 7. Verification

- **Per PR:** `bun run typecheck`, `bunx prettier --check .`, `bun run check-versions`, `bun run validate`, `bun test packages/flux packages/k8s`, `bun run render-all`, `bun run render-charts`. `render-flux <cluster> --check` hashes before and after; refactors must match.
- **Secret equivalence without exposure:** for each Secret key, `kubectl get secret -o jsonpath='{.data.<key>}' | base64 -d | sha256sum` before and after, compared as hashes only. The standing orders give the exact helper.
- **Live checks (a new `tools/verify-openbao.ts`):** each store Ready, canary KV readable on every cluster, token age under TTL, a canary certificate issues and chains to the root, CRL and OCSP answer, the newest snapshot is under 26 hours old, no Secrets Manager reads in CloudTrail from the clusters after Phase 4.
- **Drills:** OpenBao restore (P2.7); refresher failure (P3.4); a platform cold-start paper drill that walks Omni, platform, Flux, ESO and Parameter Store, truenas-csi, cert-manager, OpenBao unseal and restore, and downstream token delivery, checking each dependency against the app's `dependsOn`.
- **Kind rig as regression suite:** `tools/experiments/spikes/s8-openbao/check.sh` after any change to ESO, cert-manager or OpenBao versions.

## 8. Autonomy mechanics

- **Sessions.** One phase per session where possible. State lives in the repo, not in memory: `docs/openbao-adoption-approvals.md` (decisions, approvals, soak start times) and the GitHub tracking issues (one epic, one issue per task, labelled `ready-for-agent`).
- **No soak windows.** Verification in section 4.4 replaces waiting.
- **Subagents.** I coordinate and keep decisions, publication and final acceptance. Lanes that can run in parallel: Phase 0 (P0.2 `scout`, P0.4 `worker`), Phase 1 (P1.1 and P1.2), Phase 2 (P2.1, P2.2, P2.3), Phase 4 (one lane per cluster, serialised by soak). Every PR gets an independent `reviewer` before auto-merge; findings of fact in write-ups get an `evidence-auditor`. A `researcher` verifies upstream behaviour before the plan relies on it; an `oracle` is used once for the cutover design review before Phase 4. Briefs use the templates in the standing orders.
- **Stop conditions.** Any of: a hash mismatch; an ExternalSecret not Ready after two reconcile intervals; a Pulumi preview with a delete or replace not in the plan; OpenBao sealed; an alert from Gatus in the affected path; a render hash change on a refactor; an unexpected AWS identity; your message.
- **Reporting.** At the end of each task: PR link, hashes compared, checks run, and anything surprising. At the end of each phase: the state of the ledger and the next gate.

## 9. Risks

| Risk                                                                                            | Mitigation                                                                                                                                                |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Circular dependency on a platform rebuild                                                       | The bootstrap tier in Parameter Store; `dependsOn` ordering; the paper drill; platform apps that start OpenBao do not read OpenBao.                       |
| Token expiry cascades (ESO store flips to `InvalidProviderConfig`, S8 result 10)                | 1h TTL with 20 minute refresh (two missed refreshes tolerated); Gatus alert on token age; existing Secrets and certificates keep working.                 |
| A compromised refresher mints tokens for every downstream cluster                               | Role limited to `downstream-*`; `token_explicit_max_ttl`; policies fixed per role; audit device; the pod's egress limited to the API server and OpenBao.  |
| OpenBao compromise exposes everything                                                           | Least-privilege policies per cluster; network policy; audit log; Pulumi remains the source so a rebuild with new keys is possible; no root token at rest. |
| Seal key loss                                                                                   | Key in Parameter Store and recoverable from Pulumi state (the key is generated in Pulumi). Snapshot restore tested.                                       |
| Pulumi `protect: true` blocks removal                                                           | Phase 7 clears `protect` in one reviewed apply before the removal apply.                                                                                  |
| Parameter Store behaves differently from Secrets Manager under ESO (JSON `property`, size, KMS) | Canary in P1.4 before any app moves; advanced tier for the one large value.                                                                               |
| cert-manager's in-tree Vault issuer is moving to an external project (READ)                     | Pin and put cert-manager on the review-only path for OpenBao-affecting changes; the kind rig is the regression test.                                      |
| Agent mistakes with broad credentials (root today)                                              | D1; CloudTrail review at the end of each phase; no deletions without G5.                                                                                  |
| Drift between Parameter Store, Secrets Manager and OpenBao during the dual-write                | Hash comparisons at each step; `check-secret-inventory`; the dual-write lasts one soak window per cluster.                                                |

## 10. Effort

ASSUMED, in agent sessions rather than calendar time: Phase 0 one, Phase 1 one, Phase 2 two, Phase 3 one, Phase 4 three, Phase 5 two, Phase 6 one to two, Phase 7 one. About twelve sessions, with no waiting between cutovers beyond the in-session checks.

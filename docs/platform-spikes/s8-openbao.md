# S8: OpenBao as the secret store and CA

Status: run on 2026-12-21 on two local kind clusters (Kubernetes v1.35.0), a stand-in for the platform and one for a downstream cluster. Nothing ran on the homelab clusters, in AWS, or in Pulumi. Rig: `tools/experiments/spikes/s8-openbao/`; `setup.sh` rebuilds it from scratch and `check.sh` asserts the core results (11 of 11 pass on a clean rebuild).

Versions: OpenBao 2.7.4, external-secrets chart 2.15.0, cert-manager v1.22.0 (the versions `packages/versions/versions.ts` pins).

Evidence labels:

- **TESTED**: ran in the rig.
- **READ**: taken from upstream documentation or from this repo's configuration, not run.

## 1. Question

Can OpenBao on the platform cluster replace Secrets Manager for everything except the bootstrap tier, and replace the Pulumi-issued intermediate CAs, with downstream clusters authenticating through the existing platform-to-downstream push?

## 2. Design tested

- OpenBao on the platform, raft storage, `static` auto-unseal (a 32-byte key supplied from a Kubernetes Secret).
- The platform's refresher (a CronJob, the analogue of `push-token-refresher`) logs in with in-cluster Kubernetes auth, creates a short-lived orphan token from a per-cluster token role, and writes it to a platform Secret. An ESO `PushSecret` delivers it into the downstream cluster.
- Downstream ESO (`vault` and `openBao` providers) and cert-manager's Vault issuer authenticate with `tokenSecretRef` and that token.
- KV v2 for secrets. One PKI mount per downstream cluster; each intermediate key is generated inside OpenBao and signed by a root held outside it.
- The refresher's token TTL was 4 minutes and the schedule 1 minute, to exercise expiry quickly. Production values would follow `push-token-refresher` (3600 seconds, 20 minutes).

## 3. Results

| #   | Result                                                                                                                                                                                                                                                                                                                                                                    | Evidence                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| 1   | Static seal: initialises, auto-unseals on start and on pod restart. The recovery seal is Shamir 1 of 1.                                                                                                                                                                                                                                                                   | TESTED                             |
| 2   | A wrong static key leaves the pod sealed, retrying every 5 seconds with `cipher: message authentication failed`; restoring the key unseals it with no other action.                                                                                                                                                                                                       | TESTED                             |
| 3   | Disaster recovery: raft snapshot, delete the PVC, start a fresh pod, `init` with the same static key, `snapshot restore -force`. The original root token, KV data, both PKI issuers and the Kubernetes auth role came back; the fresh init's root token stopped working. Consumers recovered by themselves. A new certificate then issued from the restored intermediate. | TESTED                             |
| 4   | In-cluster Kubernetes auth (the local reviewer token) works for the refresher and for the platform ESO store. No reviewer-token upkeep.                                                                                                                                                                                                                                   | TESTED                             |
| 5   | Pushed OpenBao tokens work for ESO's `vault` provider, ESO's dedicated `openBao` provider and cert-manager's Vault issuer. Tokens rotated every minute across more than 20 expiries with no consumer restart.                                                                                                                                                             | TESTED                             |
| 6   | An internal-cluster token is refused (`403`) on the external cluster's KV path and on the external PKI mount.                                                                                                                                                                                                                                                             | TESTED                             |
| 7   | Refresher boundary: it can create tokens only through `downstream-*` roles and only with that role's allowed policy. Asking for `root`, its own policy or another cluster's policy is refused; omitting `policies` yields the role's policy, not the refresher's. It cannot read KV or list policies.                                                                     | TESTED                             |
| 8   | Gap found: the refresher could request `ttl=720h` and receive it. A `token_explicit_max_ttl=10m` on the role clamps it (4m request granted 240s, 720h request granted 600s).                                                                                                                                                                                              | TESTED                             |
| 9   | Revocation: after revoking the live token, ESO failed within 5 seconds, kept the last target Secret, and recovered 66 seconds later (next refresh, push and ESO retry).                                                                                                                                                                                                   | TESTED                             |
| 10  | Refresher stopped: first failure 212 seconds later (about one TTL). The ClusterSecretStore went `InvalidProviderConfig` and ExternalSecrets errored, but the last target Secrets and the already-issued certificate stayed intact. New issuance failed. Recovery was 41 seconds after resuming.                                                                           | TESTED                             |
| 11  | PKI: cert-manager issues from the OpenBao intermediate; the chain verifies against the external root; role domains are enforced (`subject alternate name x.lab53.net not allowed by this role`).                                                                                                                                                                          | TESTED                             |
| 12  | Revocation infrastructure: a revoked serial appears in the CRL (signature verifies) and OCSP answers `revoked` with a valid signature. The leaf carries the CRL and OCSP URLs.                                                                                                                                                                                            | TESTED                             |
| 13  | ACME: the directory endpoint serves (`newAccount`, `newOrder`, `revokeCert`, ...). Issuing a certificate over ACME was not tried.                                                                                                                                                                                                                                         | TESTED (directory only)            |
| 14  | OIDC rework: ESO `PushSecret` writes a platform Secret into OpenBao KV through the `vault` provider with Kubernetes auth; a downstream ExternalSecret read it, and an update propagated across token rotations.                                                                                                                                                           | TESTED                             |
| 15  | ESO's dedicated `openBao` provider cannot push in 2.15.0: the `PushSecret` errored (`set secret failed`) and nothing was written. It reads fine.                                                                                                                                                                                                                          | TESTED                             |
| 16  | `token_bound_cidrs`: a token bound to the node range was refused and one bound to the pod range was accepted, so OpenBao saw the pod IP in kind. Your Cilium runs tunnel mode with `enable-ipv4-masquerade=true`, so real traffic should arrive as the node IP.                                                                                                           | TESTED in kind; real clusters READ |

## 4. Corrections the rig forced

1. With `token_no_default_policy=true`, the downstream policy must grant `auth/token/lookup-self` (the `vault` provider validates with it) and `sys/mounts/secret` (the `openBao` provider validates with it). Without them both stores report `InvalidProviderConfig`.
2. PKI roles need `require_cn=false`. cert-manager sends DNS SANs only, so a role that requires a common name returns `the common_name field is required`.
3. A `write` to a PKI role replaces every field. Re-writing a role with one parameter silently reset `key_type` to `rsa`. Always send the whole role.
4. Token roles need `token_explicit_max_ttl` (finding 8).
5. cert-manager's token auth does not refresh tokens (its documentation says so). The refresher is what makes it work.

## 5. Findings from upstream documentation (READ)

- cert-manager v1.22.0 keeps the in-tree Vault issuer on by default. The external `vault-issuer` is opt-in (`externalIssuers.vault`) and marked experimental, and its repository says it is not ready for production. The in-tree issuer is being migrated out, so the Vault issuer's long-term home is uncertain.
- ESO's Vault provider supports the KV engine only. Other engines need the Vault generator.
- OpenBao 2.7.0 removed vendor-specific auto-unseal mechanisms (`awskms`, `gcpckms`, ...) from the standalone binary; they are KMS plugins now. `static` and `transit` remain built in. A later move from `static` to a KMS seal is a documented migration with downtime.
- OpenBao 2.7.x release notes list security advisories in recent releases; plan for regular upgrades.

## 6. Not tested

- Pulumi managing OpenBao policies, roles and mounts through the Vault provider. The rig configured everything with the CLI.
- TLS on the OpenBao listener, the `caBundle` trust path, and OpenBao issuing its own listener certificate (the bootstrap catch: the platform needs a static CA until OpenBao is up).
- The real `trustedIssuers` push chain. The rig pushed with a static ServiceAccount token; the production path is already in use for the OIDC secrets.
- Cilium network policy, Talos, iSCSI storage, restic backup of the raft volume (the rig tested snapshots).
- ACME issuance and whether Proxmox, TrueNAS or UniFi accept a custom ACME directory with External Account Binding.
- Static key rotation (`previous_key`), multi-node raft, OpenBao upgrades, audit devices, resource use.

## 7. Decision

The design works. Go ahead, with these changes to the plan:

1. Mint downstream credentials as OpenBao tokens and push them with the existing push mechanism, as tested. Use short TTLs, a `token_explicit_max_ttl` on every token role, one orphan single-policy token per cluster, and `token_bound_cidrs` at the node-subnet level.
2. Use in-cluster Kubernetes auth on the platform only. No downstream auth methods are needed.
3. Use the `vault` provider in ESO for now. The `openBao` provider reads but cannot push.
4. Keep the PKI roots outside OpenBao (Pulumi), and have OpenBao generate and hold the intermediate keys.
5. Put the static seal key in the bootstrap tier in AWS and keep a copy in Pulumi state.
6. Back up with raft snapshots (tested) in addition to any volume backup.

Follow-up work, in order: a Pulumi project that owns the OpenBao configuration; the OpenBao app with TLS, network policy and backups; generalise `push-token-refresher`; the PKI cutover per cluster; then the OIDC rework (below).

## 8. OIDC rework

Result 14 shows the platform can push authentik's OIDC client secrets into OpenBao KV and downstream clusters can read them with the same token they use for everything else. That would replace the `oidc-secrets` namespace, the `k8s-oidc-secrets` store, and the per-app pushed Secrets with one store per cluster. The follow-up prompt is `~/downloads/openbao-oidc-rework-prompt.md`.

## 9. P0.4 results (rig extended, 2026-12-21)

Task P0.4 of `docs/openbao-adoption-plan.md` rebuilt the rig around the production configuration. `setup.sh` rebuilds it in about 4 minutes and `check.sh` passes 34 of 34 assertions (the original 11 plus 23 new ones). All labels are TESTED in the rig unless stated.

**Proved**

- The official chart `openbao/openbao` 0.30.9 (app v2.7.4) deploys OpenBao as one replica with raft on a PVC, a static seal, a TLS listener and no UI. The values file for production is `tools/experiments/spikes/s8-openbao/platform/chart-values.yaml`; rig-only parts are in `platform/rig-nodeport.yaml`, `platform/tls.yaml` (node IP SAN) and `env.sh`.
- The static seal key as a 64-character hex string in an environment variable works: `current_key = "env://BAO_UNSEAL_KEY"` with the variable filled from a Kubernetes Secret. Init, auto-unseal after a pod restart, a pod that stays sealed with a different hex key (`message authentication failed` in the log) and unsealing again after the key is restored all behave as with the raw file of S8.
- TLS: cert-manager issues the listener certificate from a CA issuer; a client without the CA is refused, plain HTTP is rejected, and the downstream ESO stores, cert-manager issuers, the platform ESO store and the refresher all work with a `caBundle`.
- Pulumi project `s8-openbao-config` (`@pulumi/vault` 7.14.1, `@pulumi/tls`) owns the KV mount, every policy file, the token roles, Kubernetes auth (local reviewer, roles `refresher` and `eso-platform`), AppRole, both PKI mounts with intermediates generated inside OpenBao and signed by a tls-provider root, and the full PKI roles, URLs, cluster and CRL settings. After `pulumi up`, `pulumi preview` shows no changes, and changing one policy file shows exactly one update.
- The AppRole `pulumi` logs in with a 1 hour token carrying only `pulumi-writer`. That token writes and reads KV under `secret/`, and is refused on `sys/mounts`, policy writes, `auth/` role reads, `auth/token/create` and the PKI mounts. A login from outside the bound CIDR is refused. A separate Pulumi program using only that token created and destroyed a `vault.kv.SecretV2`.

**Differed from the plan**

1. The audit device cannot be enabled through the API in OpenBao 2.7.4 (`cannot enable audit device via API; use declarative, config-based audit device management instead`). The plan put it in the Pulumi project; it is an `audit` block in the chart's server configuration (`file_path = stdout`), and enabling it needs a pod restart.
2. The `pulumi-writer` policy needs `auth/token/lookup-self` (read): the Vault provider looks the token up and fails with 403 otherwise.
3. A workstation login through the NodePort reaches OpenBao from the kind node's bridge address (`10.244.0.1`, SNAT), not from the workstation's address, so the rig binds the role to the pod CIDR (`pulumi.sh` reads it from the node). A login from inside the pod comes from `127.0.0.1` and is refused. What address OpenBao sees behind the real Gateway is ASSUMED, not tested; verify before binding the production role.
4. The refusal for a wrong CIDR reads `source address ... unauthorized by CIDR restrictions`, not `permission denied`.
5. The Vault provider rewrites PKI role TTLs to seconds; passing `720h` gave a permanent diff, so the project passes seconds as a string.
6. `tls.LocallySignedCert` accepts `maxPathLength` and `setSubjectKeyId` but cannot set an authority key identifier; the real `lab-pki` root is the same provider, so this is the same behaviour as production signing.
7. The chart names resources after the release: with release `openbao` the pod is `openbao-0`, the Services are `openbao`, `openbao-active`, `openbao-standby` and `openbao-internal`, the ServiceAccount is `openbao`. The rig used `bao-0` before.
8. The chart's readiness probe default fails on an uninitialised server, which blocks a Helm `--wait` before `operator init`. The values use `uninitcode=204`; a sealed server is deliberately not ready.
9. The chart's `auth-delegator` binding is on its own ServiceAccount, so the Kubernetes auth config needs no reviewer token.
10. `@pulumi/vault` was added to the root `package.json` here (plan task P2.1 lists it later).

**Not proved**

- OpenBao reloading a renewed cert-manager certificate (SIGHUP or restart) was not tested; production needs a reload path.
- The `BackendTLSPolicy` and Gateway path (the rig uses a NodePort), Cilium policy, iSCSI and Talos are untouched.
- The AppRole bound to real node or workstation addresses, the renewal of the AppRole secret ID, and revoking the initial root token (the rig keeps it).
- The chart's `snapshotAgent` and `gateway` options (the chart has them) were not used or evaluated.
- Whether the chart renders correctly through Flux's helm-controller and the repo's `mirrorParameters`.

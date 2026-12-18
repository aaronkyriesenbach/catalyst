# Handoff: PKI stack, omni-platform and follow-ups

Historical: cluster0 was retired on 2026-12-18 (`docs/cluster0-decommission.md`). Paths and cluster0 steps below describe the lab as it was on the date below.

State as of 2026-11-29. This document is for whoever picks up the remaining AWS IaC work. It assumes the repo conventions in `AGENTS.md`.

## Where things stand

| Area                 | State                                                                                                                                                                                                                  |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lab-aws-foundation` | Applied. KMS key and alias `alias/lab53-pki`, Omni backup bucket and IAM user, SES identity `lab53.net`, ESO, apprise and authentik IAM users.                                                                         |
| `cluster0-secrets`   | Applied. 17 Pulumi-owned secrets (16 supplied credentials plus `authentik-secret-key`, and the shared restic password).                                                                                                |
| Secrets Manager      | Exactly those 17 secrets, all tagged `managed-by=pulumi`. Everything the cluster generates lives only in the cluster.                                                                                                  |
| ESO                  | Read-only IAM (`GetSecretValue`, `DescribeSecret`). No PushSecrets. Cross-namespace copies use `k8s-*` ClusterSecretStores.                                                                                            |
| Backups              | 12 repo directories on the restic server (13 repos), all with the shared password as the only key. Two are orphans left on purpose: `arr/prowlarr-config` and `linkwarden/linkwarden-data`.                            |
| `lab-pki`            | Applied 2026-11-29. Root CA and the `cluster0` intermediate, in `infra/pki`. Intermediate published at `lab53/cluster0/cert-manager/internal-ca`. The `cluster0` cutover is done and `internal-ca` now issues from it. |
| Not started          | Any `omni-*` stack.                                                                                                                                                                                                    |

Stacks live in the Pulumi Cloud org `pulumi-cinnamon629-passmail-net-org`, so a stack reference looks like `pulumi-cinnamon629-passmail-net-org/lab-aws-foundation/prod`.

Quick checks that the current state is intact:

```sh
aws secretsmanager list-secrets --query 'length(SecretList)'     # 17
kubectl get externalsecret -A | rg -v SecretSynced               # nothing but the header
kubectl get pushsecret -A                                        # No resources found
kubectl get clustersecretstore                                   # aws-secrets-manager, k8s-authentik, k8s-crowdsec, k8s-gatus: Valid
(cd infra/aws/foundation && pulumi preview)                      # unchanged
(cd infra/pki && pulumi preview)                                 # unchanged
(cd clusters/cluster0/infra/secrets && pulumi preview)           # unchanged
```

Secrets deleted on 2026-11-29 (54 in total: 7 on the first pass, then 20 cluster-generated values and 27 old restic passwords) are in a 7-day recovery window until 2026-12-06. Recover one with `aws secretsmanager restore-secret --secret-id <name>`. None is needed.

## 1. PKI stack (`lab-pki`): done, `cluster0` cut over

`infra/pki` is applied (stack `prod`, secrets provider `awskms://alias/lab53-pki?region=us-east-1`). It holds a P-384 root (10 years, `pathLen:1`) and a P-384 `cluster0` intermediate (5 years), all protected, with keys KMS-encrypted in state. `index.ts` lists the clusters that get an intermediate; add `omni` there. The secret at `lab53/cluster0/cert-manager/internal-ca` has `tls.crt` (intermediate then root), `tls.key` and `ca.crt` (root), and was verified: chain order, signatures, key match, and that the keys are not in plaintext in state.

Known limits: the `tls` provider cannot encode `pathLen:0`, so the intermediate is `CA:TRUE` with no path length (the root's `pathLen:1` is encoded). Name constraints are not supported either. The `cluster0` cert-manager chain behaviour was verified in the cutover: the CA issuer returns the leaf plus the intermediate in `tls.crt` and the root in `ca.crt`.

Pulumi's AWS KMS client cannot read `aws login` sessions. Run `eval "$(aws configure export-credentials --format env)"` in the shell first.

The remainder of this section is the original plan, kept for reference. The steps and the cutover are done; the results are under Cluster cutover.

### Goal

One root CA owned by Pulumi, with its key encrypted by your own KMS key so Pulumi Cloud cannot read it. Each cluster gets its own intermediate CA. The root key never leaves Pulumi state. Appliances trust the root once, so rebuilding or adding a cluster never touches their trust stores.

Losing the KMS key or the AWS account loses the root key. That is acceptable: you accepted rotating the root, so recovery is to generate a new root and re-trust it once. There is no offline copy.

### What existed before the cutover

- `clusters/cluster0/apps/cert-manager/internal-ca.ts` defines a self-signed bootstrap `ClusterIssuer`, a `Certificate` named `internal-root-ca` (10-year, `privateKey.rotationPolicy: Never`) and a `ClusterIssuer` named `internal-ca` backed by the Secret `internal-root-ca` in `cert-manager`. That Secret holds `ca.crt`, `tls.crt` and `tls.key`.
- `clusters/cluster0/apps/trust-manager.ts` publishes a `Bundle` named `internal-root-ca-bundle`. Its source is `internal-root-ca` key `ca.crt`, and its target ConfigMaps are in the `traefik` and `stalwart` namespaces.
- `clusters/cluster0/apps/traefik/externalApps.ts` issues one leaf per appliance (`unifi`, `truenas`, `proxmox`: `<name>-backend-cert` in `traefik`), 90 days, renewed 30 days early, key rotated each time, from `internal-ca`. A `BackendTLSPolicy` makes Traefik verify each appliance against `internal-root-ca-bundle`.
- `clusters/cluster0/apps/external-cert-deployer.ts` runs one CronJob per appliance that pushes the leaf to the appliance. Gatus heartbeats alert if a deploy stops.
- `clusters/cluster0/tools/sync-external-certs.ts` copies the root (`tls.crt` of `internal-root-ca`) and each leaf out of the cluster for the appliances.

### Prerequisites

- `alias/lab53-pki` exists in `us-east-1` (foundation output `pkiKeyAliasName`; ARN is `pkiKeyArn`).
- AWS credentials that can use that key. The key policy is the account default, so any principal with KMS permissions in the account can use it. Tightening it to one admin principal is a follow-up.

### Steps

1. **Create the project** at `infra/pki` (`name: lab-pki`, `runtime: bun`). It is lab-wide because the root is shared, so it does not belong under `clusters/<name>/infra`. Initialize the stack with the KMS provider:

   ```sh
   cd infra/pki
   pulumi stack init prod --secrets-provider="awskms://alias/lab53-pki?region=us-east-1"
   pulumi config set aws:region us-east-1
   ```

2. **Generate a fresh root.** Do not import the cluster's current root key. This is a sketch; check the argument names against the installed `@pulumi/tls` (5.6.3) before relying on it:

   ```ts
   const rootKey = new tls.PrivateKey(
     "root",
     { algorithm: "ECDSA", ecdsaCurve: "P384" },
     { protect: true },
   );

   const rootCert = new tls.SelfSignedCert(
     "root",
     {
       privateKeyPem: rootKey.privateKeyPem,
       isCaCertificate: true,
       subject: { commonName: "lab53 root ca", organization: "lab53" },
       validityPeriodHours: 87600,
       allowedUses: ["cert_signing", "crl_signing"],
     },
     { protect: true },
   );
   ```

   The provider recreates a certificate whose validity falls inside `earlyRenewalHours`. With a 10-year validity that only matters near expiry, and `protect` stops an accidental replacement.

3. **Sign one intermediate per cluster** (`cluster0` now, `omni` later) with `tls.PrivateKey`, `tls.CertRequest` and `tls.LocallySignedCert` (`caPrivateKeyPem` and `caCertPem` from the root, `isCaCertificate: true`, `allowedUses: ["cert_signing", "crl_signing"]`, a shorter validity such as 5 years). The `tls` provider cannot set a path length or name constraints. If you want them, generate the intermediate with `openssl` through `@pulumi/command` instead.

4. **Write each intermediate to AWS** as a Pulumi-owned secret with the `managed-by=pulumi` tag, at `lab53/<cluster>/cert-manager/internal-ca`. Use a JSON secret string with three keys: `tls.crt` (intermediate followed by the root), `tls.key`, and `ca.crt` (the root only). Follow the pattern in `clusters/cluster0/infra/secrets/index.ts`, and keep the key built with `awsSecretKey`.

   ESO's IAM policy already reads `lab53/cluster0/*`, so no IAM change is needed for `cluster0`.

5. **Apply and inspect** before any cluster change:

   ```sh
   pulumi up
   aws secretsmanager get-secret-value --secret-id lab53/cluster0/cert-manager/internal-ca \
     --query SecretString --output text | python3 -c 'import sys,json;d=json.load(sys.stdin);open("/tmp/ca.crt","w").write(d["ca.crt"]);open("/tmp/chain.crt","w").write(d["tls.crt"])'
   openssl verify -CAfile /tmp/ca.crt /tmp/chain.crt
   ```

### Cluster cutover (done 2026-11-29)

Do these as separate commits and check each one before the next.

1. **Add the new secret and overlap trust.** Add an `ExternalSecret` in `cert-manager` that builds a `kubernetes.io/tls` Secret named `internal-ca` (use `dataFrom: [{ extract: { key } }]` with `target.template.type: kubernetes.io/tls`, so the three keys map straight through). Add its `ca.crt` as a second source on the trust-manager `Bundle`. Confirm the ConfigMaps in `traefik` and `stalwart` now contain both roots:

   ```sh
   kubectl get cm -n traefik internal-root-ca-bundle -o jsonpath='{.data.ca\.crt}' | rg -c 'BEGIN CERTIFICATE'   # 2
   ```

2. **Get the new root onto whatever trusts the old one.** The existing design doc says the root sits in the appliances' trust stores, so identify exactly where (TrueNAS, Proxmox, UniFi) and install the new root alongside the old. Update `sync-external-certs.ts` to read `ca.crt` from the new Secret.
3. **Switch the issuer.** Point `ClusterIssuer/internal-ca` at the `internal-ca` Secret. Then force the three `*-backend-cert` leaves to re-issue. Do not delete the root `Certificate`'s Secret to do it. Deleting a leaf's own Secret is fine, since leaf keys rotate every renewal anyway, or install `cmctl`.
4. **Verify the chain end to end.**
   - Each re-issued leaf's `tls.crt` must contain the leaf and the intermediate. This is the main unverified assumption: confirm cert-manager's CA issuer appends the chain from the CA Secret's `tls.crt`. If it does not, put the intermediate into the trust bundle as a fallback.
   - The appliances must present leaf plus intermediate, because Traefik validates against the root only.
   - The deploy CronJobs succeed and Gatus shows the `certificates_*` heartbeats green.
5. **Clean up.** Remove the old root from the `Bundle`, delete the bootstrap issuer and the `internal-root-ca` `Certificate` and Secret from `internal-ca.ts`, and update `internalRootCaSecretName` and its users (`cert-manager/common.ts`, `sync-external-certs.ts`, the trust-manager app).

Results:

- The appliances never held the root: the deployer pushes only the leaf chain and Traefik is the only verifier (Stalwart gets the same bundle). Step 2 reduced to updating `sync-external-certs.ts`. If you installed the old root file on any device by hand, that device needs the new one (`bun run sync-external-certs` writes it).
- Before the issuer switch, a throwaway issuer confirmed cert-manager v1.21.3 returns leaf plus intermediate in `tls.crt` and the root in `ca.crt`.
- After re-issuing, all five endpoints (UniFi, TrueNAS, three Proxmox addresses) verified a TLS connection trusting only the new root, the three Gatus `certificates_*` heartbeats were green, and the deployer reported "already in sync".
- Cleanup is complete: the bootstrap issuer, the `internal-root-ca` Certificate, its Secret (so the old root key is gone) and `internalRootCaSecretName` are removed, and the Bundle has only the new root. There is no rollback to the old CA.
- Bundle and Secret keep the names `internal-root-ca-bundle` and `internal-ca`.

### Omni

Omni's `platform/cert-manager.ts` only uses ACME (`letsencrypt`) today, so it needs no intermediate until something there uses an internal CA. When it does, read `lab53/omni/cert-manager/internal-ca` with `aws.secretsmanager.getSecretVersionOutput` and create the Kubernetes Secret in `omni-platform` directly. That avoids a stack dependency and does not need ESO.

## 2. Initialize omni-platform

### Current state

No `omni-*` stack exists in Pulumi Cloud. `lab-unifi`, `lab-proxmox`, `lab-truenas`, `lab-aws-foundation` and `cluster0-secrets` do. Each omni `Pulumi.prod.yaml` still has `PLACEHOLDER` values. The full runbook and "verify on first run" list are in `clusters/omni/infra/README.md`; this section covers what is new.

### Prerequisites

1. `infra/proxmox/bootstrap/README.md` is done (the Proxmox automation user and token).
2. Foundation is applied. `omni-platform` reads `backupBucketName`, `backupAccessKeyId` and `backupSecretAccessKey` from it.
3. A Cloudflare token scoped to DNS edit on the zone, for cert-manager's DNS-01 solver. The cluster0 token (`cert-manager/cloudflare-api-token`) works, but a separate token for Omni keeps the two clusters independent.

### Steps

1. Replace the placeholders. The org is `pulumi-cinnamon629-passmail-net-org`:
   - `omni-cluster`: nothing to replace; set `apiToken` (the same Proxmox token) and `unifi:apiKey`.
   - `omni-platform`: `clusterStack`, `foundationStack`, `cloudflareStack`, `truenasStack` and `aws:profile` (the profile `omni-platform` uses to write its two secrets).
   - `omni-config`: `clusterStack` and `proxmoxStack`.
2. In order, per the README: `omni-cluster`, then `omni-platform` with `omniEnabled: "false"`, then check the TrueNAS CSI driver, then `omniEnabled: "true"`, then `omni-config`.
3. For `omni-platform`, set `etcdEncryptionKey` (generate it once with `platform/generate-etcd-key.sh`) and `unifi:apiKey`. The Cloudflare DNS token and the TrueNAS API key come from the `lab-cloudflare` and `lab-truenas` stacks (apply them first), not from config. AWS credentials must be able to create secrets, because the stack writes `lab53/omni/omni/etcd-encryption-key` and `lab53/omni/omni/dex-admin-password`.

### Storage: decided

Omni's one RWO PVC (`persistence`, 16Gi) comes from the TrueNAS CSI driver over iSCSI (`clusters/omni/infra/platform/truenas-csi.ts`, StorageClass `truenas-iscsi`, reclaim `Retain`). The Talos image gained the `iscsi-tools` extension, `infra/unifi/policies.ts` allows the `omni` zone to the NAS API on 443, and `omni.ts` reads the class name from the module instead of `storageClass` config. See the Storage section of `clusters/omni/AGENTS.md`. Apply `lab-unifi` before `omni-platform` so the controller can reach the API. This was the main blocker; the first-run checks in the README are the remaining unknowns.

### Things to do or confirm

- Consider dropping the `dex-admin-password` AWS secret from `platform/aws.ts`. It regenerates on a rebuild and is also a stack output (`dexAdminPasswordOutput`). Keep the etcd key: losing it loses Omni's data.
- Omni's backup bucket and IAM user are protected resources in foundation. Do not recreate them from `omni-platform`.
- The README's first-run checks were all verified on the first bring-up; see "Verify on first run" in `clusters/omni/infra/README.md` for what each one turned out to need.

## 3. Optional follow-ups

Roughly ordered by value.

| #   | Follow-up                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Mint SES credentials in Pulumi: done 2026-11-29.** Foundation creates the `aws.iam.AccessKey`s for `apprise` and `authentik` and exports the key ids, secret key and SMTP password. `cluster0-secrets` (`secrets/ses.ts`) writes `apprise/ses-credentials` and `authentik/smtp-credentials` from them, and the old keys are deleted. Both delivery paths were tested with the old keys deactivated. See `clusters/cluster0/infra/README.md` for rotation.                                                                                                                                                                              |
| 2   | **Mint Cloudflare tokens and the tunnel in Pulumi: done 2026-11-29.** The `lab-cloudflare` stack (`infra/cloudflare`) creates the `cluster0` tunnel and two account-owned DNS tokens, and `cluster0-secrets` (`secrets/cloudflare.ts`) writes `cert-manager/cloudflare-api-token`, `external-dns/cloudflare-api-token` and `cloudflared/tunnel-credentials` from its outputs. The tunnel was replaced (the old secret could not be adopted): no failed requests out of 495 probes during the swap, and the old tunnel and the two hand-made tokens are deleted. Bootstrap token for the provider is `cloudflare:apiToken` in that stack. |
| 3   | **IRSA for ESO** (`irsa.md`), replacing the static key in the `aws-sm-credentials` Secret. The key `AKIAZCIMAN73SA2JLEOU` on user `k3s-eso-sm-backup` predates Pulumi and is not in state. At minimum, rotate it.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 4   | **Tighten the KMS key policy** to one admin principal, and stop using the AWS root login for day-to-day work.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 5   | **Fix the Pulumi toolchain warnings.** The host CLI is v3.237.0 while `@pulumi/pulumi` is 3.277.0, and the Nix-provided plugins on `$PATH` (aws 7.29.0, random 4.19.2) are older than the pinned 7.55.0 and 4.21.6. Everything works, but install the pinned plugins or drop the Nix ones from `$PATH`.                                                                                                                                                                                                                                                                                                                                  |
| 6   | **Backups that stopped: decided 2026-11-30.** The arr config volumes stay unbacked up on purpose (backups were removed in `c6e6f8f`), and the `reader` app was removed with its repo.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 7   | **`linkwarden-data` snapshots were 0 B: done 2026-11-30.** The volume is empty because `DISABLE_BROWSER=true` means no archives are stored, so its backup is disabled. The 20Gi PVC and the Postgres backup are kept.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 8   | **`typetype` is Missing and OutOfSync** in Argo (it was before this work). Its repo holds one snapshot and is on the shared password.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 9   | **Leftover namespaces: done 2026-11-30.** `chat`, `memos`, `notediscovery`, `poznote`, `sublarr`, `sublime`, `miniflux` and `reader` are deleted, including the `miniflux` Postgres volume, which had never been backed up. The `sublarr`, `sublime`, `pocket-id` and `reader` restic repos are deleted. `pocket-id` was already gone.                                                                                                                                                                                                                                                                                                   |
| 10  | **Watch the first OIDC rotation.** The OIDC client secrets were regenerated on 2026-11-29 and rotate every 90 days (about 2027-02-27). It has never run for real. Jellyfin SSO can fail for up to about 15 minutes afterwards, until Jellarr's next 15-minute run.                                                                                                                                                                                                                                                                                                                                                                       |
| 11  | **Comments removed by the edit tooling.** A few pre-existing comments were stripped while editing, for example the note that Garage needs a 32-byte hex RPC secret in `apps/typetype/secrets.ts`, and the arr and kyoo notes on API keys and re-syncs. Reinstate any you want through the comment-exception flow.                                                                                                                                                                                                                                                                                                                        |

Out of scope and left alone on purpose: the personal SES identities (`kyriesenba.ch`, `trpr@kyriesenba.ch`), the legacy IAM roles, the Cognito and Amplify pieces, the `mpmonitor` DynamoDB table, the `wdc4of5-73zictb` bucket and the Route53 zones for personal domains. The old Terraform state bucket `lab53-iac` is already deleted.
